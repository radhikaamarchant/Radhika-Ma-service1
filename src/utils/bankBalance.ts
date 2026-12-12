import { Investment, Business, Investor, GlobalSettings } from "../types";

export function calculateFinancials(
  investments: Investment[],
  businessId: string | null,
  marketTrends: Record<string, number>,
  settings: GlobalSettings | null,
  businesses: Business[] = []
) {
  const activeInvestments = investments.filter(
    (inv) =>
      inv.status === "active" &&
      (businessId ? inv.businessId === businessId : true),
  );

  const capitalInvested = activeInvestments.reduce(
    (sum, inv) => sum + inv.amount,
    0,
  );

  let profitBooked = 0;
  activeInvestments.forEach((inv) => {
    let trend = marketTrends[inv.businessId] || 0;
    
    profitBooked += inv.amount * (trend / 100);
  });

  let commissionTax = 0;
  let rmasCommissionBusiness = 0;
  let rmasCommissionInvestor = 0;

  const bCommPercentage = settings?.profitCommission?.value ?? 5;
  const iCommPercentage = settings?.investmentCommission?.value ?? 1;

  if (profitBooked > 0) {
    rmasCommissionBusiness = profitBooked * (bCommPercentage / 100);
    rmasCommissionInvestor = profitBooked * (iCommPercentage / 100);
    commissionTax = rmasCommissionBusiness + rmasCommissionInvestor;
  }

  const currentValue = capitalInvested + profitBooked - commissionTax;

  return {
    capitalInvested,
    profitBooked,
    commissionTax,
    rmasCommissionBusiness,
    rmasCommissionInvestor,
    currentValue,
    activeInvestments,
  };
}export function getUnifiedBankBalance(
  entityName: string,
  businesses: Business[],
  investors: Investor[],
  investments: Investment[],
  settings?: GlobalSettings | null,
) {
  const safeEntityName = typeof entityName === "string" ? entityName : "";
  let balance = 0;
  const isAdmin =
    safeEntityName === "Radhika M" ||
    safeEntityName.includes("Admin") ||
    safeEntityName === "Radhika Merchant" ||
    safeEntityName === "Radhika Marchant";

  if (isAdmin) {
    balance = 300000000; // 30 Crore base balance

    businesses.forEach((b) => {
      if (b.id !=="admin_business" && b.registrationFee) {
        balance += b.registrationFee;
      }
    });


    investors.forEach((i) => {
      if (i.id !== "admin_investor" && i.rmasServiceCharge) {
        balance += i.rmasServiceCharge;
      }
      if (i.fundHistory) {
        i.fundHistory.forEach((f) => {
          if (f.category === "tax" && f.type === "WITHDRAW") {
            balance += Number(f.amount || 0);
          } else if (i.id === "admin_investor" && f.category === "transfer") {
            if (f.type === "ADD") balance += Number(f.amount || 0);
            if (f.type === "WITHDRAW") balance -= Number(f.amount || 0);
          }
        });
      }
    });
  } else {
    // Normal entities initial deductions
    const normalizedName = safeEntityName.trim().toLowerCase();
    const biz = businesses.find(
      (b) => b.ownerName === safeEntityName || b.name === safeEntityName,
    );
    const invt =
      investors.find((i) => i.name === safeEntityName) ||
      investors.find((i) => (i.name || "").trim().toLowerCase() === normalizedName);

    if (biz && biz.id !== "admin_business" && biz.registrationFee)
      balance -= biz.registrationFee;
    if (invt && invt.id !== "admin_investor" && invt.rmasServiceCharge)
      balance -= invt.rmasServiceCharge;
      
    if (biz && biz.addedFunds) {
      biz.addedFunds.forEach(f => {
        balance += Number(f.amount || 0);
      });
    }
    if (invt && invt.fundHistory) {
      invt.fundHistory.forEach(f => {
        if (f.type === "ADD") balance += Number(f.amount || 0);
        if (f.type === "WITHDRAW") balance -= Number(f.amount || 0);
      });
    }
    if (invt && typeof (invt as any)._externalBalanceDelta === "number") {
      balance += (invt as any)._externalBalanceDelta;
    }
  }

  investments.forEach((inv) => {
    if (isAdmin) {
      if (inv.adminCommissionBusiness) balance += inv.adminCommissionBusiness;
      if (inv.adminCommissionInvestor) balance += inv.adminCommissionInvestor;
      if (inv.status === "completed" && inv.payoutDetails) {
        balance += inv.payoutDetails.rmasCommission || 0;
        balance += inv.payoutDetails.happyIncomeTax || 0;
        balance += inv.payoutDetails.rmasPrematurePenalty || 0;
        if (inv.payoutDetails.rmasSubsidyPays) {
          balance -= inv.payoutDetails.rmasSubsidyPays;
        }
      }

      // Admin Business: receives investment
      if (inv.businessId === "admin_business") {
        balance += inv.amount;
        if (inv.status === "completed" && inv.payoutDetails) {
          balance -= inv.payoutDetails.totalCredited;
          if (inv.payoutDetails.happyIncomeTax)
            balance -= inv.payoutDetails.happyIncomeTax;
        }
      }

      // Admin Investor: makes investment
      if (inv.investorId === "admin_investor") {
        balance -= inv.amount;
        if (inv.status === "completed" && inv.payoutDetails) {
          balance += inv.payoutDetails.totalCredited;
        }
      }
    } else {
      // Normal entities
      const normalizedName = safeEntityName.trim().toLowerCase();
      const biz = businesses.find(
        (b) => b.ownerName === safeEntityName || b.name === safeEntityName,
      );
      const invt =
        investors.find((i) => i.name === safeEntityName) ||
        investors.find((i) => (i.name || "").trim().toLowerCase() === normalizedName);
      const matchesInvt = Boolean(
        invt &&
          (inv.investorId === invt.id ||
            (invt.investorId && String(inv.investorId).trim() === String(invt.investorId).trim())),
      );

      if (biz && inv.businessId === biz.id) {
        balance += inv.amount;
        if (inv.status === "completed" && inv.payoutDetails) {
          const businessBurden =
            inv.payoutDetails.totalCredited +
            (inv.payoutDetails.rmasCommission || 0) +
            (inv.payoutDetails.happyIncomeTax || 0) +
            (inv.payoutDetails.rmasPrematurePenalty || 0) -
            (inv.payoutDetails.rmasSubsidyPays || 0);
          balance -= businessBurden;
        }
      } else if (matchesInvt) {
        balance -= inv.amount;
        if (inv.status === "completed" && inv.payoutDetails) {
          balance += inv.payoutDetails.totalCredited;
        }
      }
    }
  });

  // Credit Subsidy Yojna amount to Business Owner if qualifying investor sell occurred
  if (!isAdmin) {
    const biz = businesses.find(
      (b) => b.ownerName === safeEntityName || b.name === safeEntityName,
    );
    if (biz && biz.subsidyYojna && biz.subsidyYojna.status === "ACTIVE" && biz.subsidyYojna.subsidyAmount) {
      const appDateMs = new Date(biz.subsidyYojna.appliedDate || biz.subsidyYojna.sanctionDate).getTime();
      const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
      const bizInvs = investments.filter((i) => i.businessId === biz.id);
      const hasQualifyingSell = bizInvs.some((i) => {
        if (i.status !== "completed") return false;
        const sellDateMs = new Date(i.payoutDetails?.payoutDate || i.endDate || i.startDate).getTime();
        return sellDateMs >= appDateMs || Math.abs(sellDateMs - appDateMs) <= oneWeekMs;
      });
      if (hasQualifyingSell) {
        balance += biz.subsidyYojna.subsidyAmount;
      }
    }
  }

  return Math.round((balance + Number.EPSILON) * 100) / 100;
}

export function getUnifiedTransactions(
  entityName: string,
  businesses: Business[],
  investors: Investor[],
  investments: Investment[],
  settings?: GlobalSettings | null,
) {
  const safeEntityName = typeof entityName === "string" ? entityName : "";
  const transactions: any[] = [];
  const isAdmin =
    safeEntityName === "Radhika M" ||
    safeEntityName.includes("Admin") ||
    safeEntityName === "Radhika Merchant" ||
    safeEntityName === "Radhika Marchant";

  if (isAdmin) {
    // Initial balance entry for Admin
    transactions.push({
      id:"tx_initial_admin_balance",
      date:"2020-01-01T00:00:00.000Z",
      title:"Initial RMAS Bank Balance",
      description:"Starting Capital",
      amount: 300000000,
      type:"CREDIT",
      category:"capital",
    });

    businesses.forEach((b) => {
      if (b.id !=="admin_business" && b.registrationFee) {
        transactions.push({
          id: `tx_biz_reg_${b.id}`,
          date: b.registrationDate || new Date().toISOString(),
          title: `REGISTER BUSINESS`,
          description: b.name,
          amount: b.registrationFee,
          type:"CREDIT",
          category:"commission",
        });
      }
    });


    investors.forEach((i) => {
      if (i.id !=="admin_investor" && i.rmasServiceCharge) {
        transactions.push({
          id: `tx_inv_reg_${i.id}`,
          date: i.joinDate || new Date().toISOString(),
          title: `REGISTER INVESTOR`,
          description: i.name,
          amount: i.rmasServiceCharge,
          type:"CREDIT",
          category:"commission",
        });
      }
      if (i.fundHistory) {
        i.fundHistory.forEach(f => {
          if (f.category === "tax" && f.type === "WITHDRAW") {
            transactions.push({
              id: `tx_tax_${f.id}`,
              date: f.date,
              title: `Tax Penalty - ${i.name}`,
              description: f.description || "Inactivity Tax",
              amount: f.amount,
              type: "CREDIT",
              category: "commission"
            });
          } else if (i.id === "admin_investor" && f.category === "transfer") {
            transactions.push({
              id: f.id,
              date: f.date,
              title: f.title || (f.type === "ADD" ? `Transfer from ${f.senderName || "Investor"}` : `Transfer to ${f.recipientName || "Investor"}`),
              description: f.description || (f.type === "ADD" ? `Radhika UPI Transfer received from ${f.senderName || "Investor"}` : `Radhika UPI Transfer sent to ${f.recipientName || "Investor"}`),
              amount: f.amount,
              type: f.type === "ADD" ? "CREDIT" : "DEBIT",
              category: "transfer"
            });
          }
        });
      }
    });

    investments.forEach((inv) => {
      const b = businesses.find((b) => b.id === inv.businessId);
      const i = investors.find((i) => i.id === inv.investorId);
      
      const qtyText = inv.quantity ? `${inv.quantity} Qty` : `Amt: ₹${inv.amount}`;

      if (inv.adminCommissionInvestor || inv.adminCommissionBusiness) {
        const totalBuyComm = (inv.adminCommissionInvestor || 0) + (inv.adminCommissionBusiness || 0);
        transactions.push({
          id: `tx_${inv.id}_buy_comm`,
          date: inv.startDate || new Date().toISOString(),
          title: `BUY`,
          description: `${b?.name || "Unknown"} | ${i?.name || "Unknown"} | ${qtyText}`,
          amount: totalBuyComm,
          type:"CREDIT",
          category:"commission",
        });
      }

      if (inv.status ==="completed" && inv.payoutDetails) {
        transactions.push({
          id: `tx_${inv.id}_comm`,
          date: inv.payoutDetails.payoutDate || new Date().toISOString(),
          title: `SELL`,
          description: `${b?.name || "Unknown"} | ${i?.name || "Unknown"} | ${qtyText}`,
          amount: inv.payoutDetails.rmasCommission,
          type:"CREDIT",
          category:"commission",
        });
      }

      if (inv.businessId ==="admin_business") {
        transactions.push({
          id: `tx_${inv.id}_admin_recv`,
          date: inv.startDate,
          title: `Capital Received (My Business)`,
          description: `From ${i?.name}`,
          amount: inv.amount,
          type:"CREDIT",
          category:"capital",
        });
        if (inv.status ==="completed" && inv.payoutDetails) {
          transactions.push({
            id: `tx_${inv.id}_admin_payout`,
            date: inv.payoutDetails.payoutDate || new Date().toISOString(),
            title: `Settlement Paid (My Business)`,
            description: `To ${i?.name}`,
            amount:
              inv.payoutDetails.totalCredited +
              (inv.payoutDetails.happyIncomeTax || 0),
            type:"DEBIT",
            category:"settlement",
          });
        }
      }

      if (inv.investorId ==="admin_investor") {
        transactions.push({
          id: `tx_${inv.id}_admin_inv`,
          date: inv.startDate,
          title: `Investment Made (My Account)`,
          description: `In ${b?.name}`,
          amount: inv.amount,
          type:"DEBIT",
          category:"investment",
        });
        if (inv.status ==="completed" && inv.payoutDetails) {
          transactions.push({
            id: `tx_${inv.id}_admin_ret`,
            date: inv.payoutDetails.payoutDate || new Date().toISOString(),
            title: `Settlement Received (My Account)`,
            description: `From ${b?.name} (Net)`,
            amount: inv.payoutDetails.totalCredited,
            type:"CREDIT",
            category:"settlement",
          });
        }
      }
    });
    
    
    

  } else {
    // For specific business or investor
    const normalizedName = safeEntityName.trim().toLowerCase();
    const biz = businesses.find(
      (b) => b.ownerName === safeEntityName || b.name === safeEntityName,
    );
    const inv =
      investors.find((i) => i.name === safeEntityName) ||
      investors.find((i) => (i.name || "").trim().toLowerCase() === normalizedName);

    if (biz) {
      if (biz.addedFunds) {
        biz.addedFunds.forEach((f) => {
          transactions.push({
            id: f.id,
            date: f.date,
            title: `Manual Funds Added`,
            description: `Added by Owner`,
            amount: f.amount,
            type: "CREDIT",
            category: "capital",
          });
        });
      }

      if (biz.id !=="admin_business" && biz.registrationFee) {
        transactions.push({
          id: `tx_biz_reg_${biz.id}`,
          date: biz.registrationDate || new Date().toISOString(),
          title: `REGISTER BUSINESS`,
          description: `Paid to RMAS`,
          amount: biz.registrationFee,
          type:"DEBIT",
          category:"fee",
        });
      }

      const bizInvs = investments.filter((i) => i.businessId === biz.id);
      bizInvs.forEach((i) => {
        const investor = investors.find((inv) => inv.id === i.investorId);
        const investorLabel = investor?.name || "Verified Investor";
        transactions.push({
          id: `tx_${i.id}_recv`,
          date: i.startDate,
          title: `Capital Received`,
          description: `From ${investorLabel}`,
          amount: i.amount,
          type:"CREDIT",
          category:"capital",
        });
        if (i.status ==="completed" && i.payoutDetails) {
          transactions.push({
            id: `tx_${i.id}_payout`,
            date: i.payoutDetails.payoutDate,
            title: `Settlement Paid`,
            description: `To ${investorLabel}`,
            amount:
              i.payoutDetails.totalCredited +
              (i.payoutDetails.rmasCommission || 0) +
              (i.payoutDetails.happyIncomeTax || 0),
            type:"DEBIT",
            category:"settlement",
          });
        }
      });

      // Credit Subsidy Yojna to Business Owner Bank Statement upon Investor Sell
      if (biz.subsidyYojna && biz.subsidyYojna.status === "ACTIVE" && biz.subsidyYojna.subsidyAmount) {
        const appDateMs = new Date(biz.subsidyYojna.appliedDate || biz.subsidyYojna.sanctionDate).getTime();
        const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
        const qualifyingSell = bizInvs.find((i) => {
          if (i.status !== "completed") return false;
          const sellDateMs = new Date(i.payoutDetails?.payoutDate || i.endDate || i.startDate).getTime();
          return sellDateMs >= appDateMs || Math.abs(sellDateMs - appDateMs) <= oneWeekMs;
        });

        if (qualifyingSell) {
          const payoutDate = qualifyingSell.payoutDetails?.payoutDate || biz.subsidyYojna.sanctionDate || new Date().toISOString();
          transactions.push({
            id: `tx_subsidy_${biz.id}_${biz.subsidyYojna.subsidyNumber}`,
            date: payoutDate,
            title: `Rahimdullah HPG Subcidy Yojna Goverment`,
            description: `Government Subsidy Grant Released (${biz.subsidyYojna.subsidyNumber})`,
            amount: biz.subsidyYojna.subsidyAmount,
            type: "CREDIT",
            category: "subsidy",
          });
        }
      }
      
      
      
    } else if (inv) {
      if (inv.fundHistory) {
        inv.fundHistory.forEach(f => {
          if (f.category === "transfer") {
            transactions.push({
              id: f.id,
              date: f.date,
              title: f.title || (f.type === "ADD" ? `Transfer from ${f.senderName || "Investor"}` : `Transfer to ${f.recipientName || "Investor"}`),
              description: f.description || (f.type === "ADD" ? `Online Transfer received from ${f.senderName || "Investor"}` : `Online Transfer sent to ${f.recipientName || "Investor"}`),
              amount: f.amount,
              type: f.type === "ADD" ? "CREDIT" : "DEBIT",
              category: "transfer"
            });
          } else {
            transactions.push({
              id: f.id,
              date: f.date,
              title: f.title || (f.type === "ADD" ? "Funds Added" : "Funds Withdrawn"),
              description: f.description || (f.type === "ADD" ? "Added to account" : "Withdrawn to bank"),
              amount: f.amount,
              type: f.type === "ADD" ? "DEBIT" : "CREDIT",
              category: "capital"
            });
          }
        });
      }
      if (inv.id !=="admin_investor" && inv.rmasServiceCharge) {
        transactions.push({
          id: `tx_inv_reg_${inv.id}`,
          date: inv.joinDate || new Date().toISOString(),
          title: `REGISTER INVESTOR`,
          description: `Paid to RMAS`,
          amount: inv.rmasServiceCharge,
          type:"DEBIT",
          category:"fee",
        });
      }

      const invInvs = investments.filter(
        (i) =>
          i.investorId === inv.id ||
          (inv.investorId && String(i.investorId).trim() === String(inv.investorId).trim()),
      );
      invInvs.forEach((i) => {
        const business = businesses.find((b) => b.id === i.businessId);
        const businessLabel = business?.name || "Business";
        transactions.push({
          id: `tx_${i.id}_inv`,
          date: i.startDate,
          title: `Investment Made`,
          description: `In ${businessLabel}`,
          amount: i.amount,
          type:"DEBIT",
          category:"investment",
        });
        if (i.status ==="completed" && i.payoutDetails) {
          transactions.push({
            id: `tx_${i.id}_ret`,
            date: i.payoutDetails.payoutDate,
            title: `Settlement Received`,
            description: `From ${businessLabel} (Net)`,
            amount: i.payoutDetails.totalCredited,
            type:"CREDIT",
            category:"settlement",
          });
        }
      });
      
      
    }
  }

  return transactions.sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );
}

export function getUnifiedData(
  businesses: Business[],
  investors: Investor[],
  investments: Investment[],
  settings: GlobalSettings | null,
  marketTrends: Record<string, number>,
) {
  // Master logic
  return {
    businesses,
    investors,
    investments,
  };
}
