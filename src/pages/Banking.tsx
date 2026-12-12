import React, { useState } from 'react';
import { useAppContext } from '../utils/AppContext';
import { formatINR } from '../utils/mockData';
import { ArrowLeft, Search } from 'lucide-react';
import { Business, Investor } from '../types';

type EntityDetails =
  | { type: 'business'; data: Business }
  | { type: 'investor'; data: Investor };

export default function Banking() {
  const { state } = useAppContext();
  const [selectedEntity, setSelectedEntity] = useState<EntityDetails | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  const businessesWithBanks = state.businesses.filter((b) => b.bankDetails);
  const investorsWithBanks = state.investors.filter((i) => i.bankDetails);

  const allAccounts = [
    ...businessesWithBanks.map((b) => ({
      type: 'business' as const,
      data: b,
      name: b.shortName ? b.shortName.toUpperCase() : b.name,
      id: b.id,
      subtitle: b.ownerName,
      bank: b.bankDetails,
    })),
    ...investorsWithBanks.map((i) => ({
      type: 'investor' as const,
      data: i,
      name: i.name,
      id: i.id,
      subtitle: `ID: #${i.investorId}`,
      bank: i.bankDetails,
    })),
  ].filter(
    (acc) =>
      acc.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      acc.subtitle.toLowerCase().includes(searchTerm.toLowerCase()) ||
      acc.bank?.bankName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const renderStatement = () => {
    if (!selectedEntity) return null;
    const transactions: any[] = [];
    const isBusiness = selectedEntity.type === 'business';
    const bData = isBusiness ? (selectedEntity.data as Business) : null;
    const iData = !isBusiness ? (selectedEntity.data as Investor) : null;

    if (isBusiness && bData) {
      if (bData.registrationFee) {
        transactions.push({
          date: bData.registrationDate,
          description: 'Business Registration Fee',
          type: 'debit',
          amount: bData.registrationFee,
        });
      }
      if (bData.registrationCommissionPaid) {
        transactions.push({
          date: bData.registrationDate,
          description: 'RMAS Registration Commission',
          type: 'debit',
          amount: bData.registrationCommissionPaid,
        });
      }
      const businessInvestments = state.investments.filter(
        (inv) => inv.businessId === bData.id
      );
      businessInvestments.forEach((inv) => {
        transactions.push({
          date: inv.startDate,
          description: `Investment Capital Received (Inv ID: #${inv.id})`,
          type: 'credit',
          amount: inv.amount,
        });
        if (inv.adminCommissionBusiness > 0) {
          transactions.push({
            date: inv.startDate,
            description: `RMAS Admin Commission Booking (Inv ID: #${inv.id})`,
            type: 'debit',
            amount: inv.adminCommissionBusiness,
          });
        }
        if (inv.status === 'completed' && inv.payoutDetails) {
          const grossPayout =
            inv.payoutDetails.totalCredited +
            inv.payoutDetails.rmasCommission +
            inv.payoutDetails.happyIncomeTax;
          transactions.push({
            date: inv.payoutDetails.payoutDate,
            description: `Withdrawal Settlement Paid (Inv ID: #${inv.id})`,
            type: 'debit',
            amount: grossPayout,
          });
        }
      });
    } else if (iData) {
      const investorInvestments = state.investments.filter(
        (inv) => inv.investorId === iData.id
      );
      investorInvestments.forEach((inv) => {
        transactions.push({
          date: inv.startDate,
          description: `Investment Distributed (Inv ID: #${inv.id})`,
          type: 'debit',
          amount: inv.amount,
        });
        if (inv.adminCommissionInvestor > 0) {
          transactions.push({
            date: inv.startDate,
            description: `RMAS Admin Commission Booking (Inv ID: #${inv.id})`,
            type: 'debit',
            amount: inv.adminCommissionInvestor,
          });
        }
        if (inv.status === 'completed' && inv.payoutDetails) {
          const grossCredit =
            inv.payoutDetails.totalCredited +
            inv.payoutDetails.happyIncomeTax +
            inv.payoutDetails.rmasCommission;
          transactions.push({
            date: inv.payoutDetails.payoutDate,
            description: `Gross Settlement Credited (Inv ID: #${inv.id})`,
            type: 'credit',
            amount: grossCredit,
          });
          if (inv.payoutDetails.happyIncomeTax > 0) {
            transactions.push({
              date: inv.payoutDetails.payoutDate,
              description: `Happy Muslim Income Tax Deduction (Inv ID: #${inv.id})`,
              type: 'debit',
              amount: inv.payoutDetails.happyIncomeTax,
            });
          }
          if (inv.payoutDetails.rmasCommission > 0) {
            transactions.push({
              date: inv.payoutDetails.payoutDate,
              description: `RMAS Settlement Commission (Inv ID: #${inv.id})`,
              type: 'debit',
              amount: inv.payoutDetails.rmasCommission,
            });
          }
        }
      });
    }

    transactions.sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    let runningBalance = 0;
    const statementRows = transactions.map((t, idx) => {
      if (t.type === 'credit') runningBalance += t.amount;
      if (t.type === 'debit') runningBalance -= t.amount;
      return { ...t, balance: runningBalance, id: idx };
    });

    const bankDetails = isBusiness ? bData?.bankDetails : iData?.bankDetails;
    const name = isBusiness ? bData?.name : iData?.name;
    const secondaryName = isBusiness
      ? `Owner: ${bData?.ownerName}`
      : `ID: #${iData?.investorId}`;

    return (
      <div className="w-full bg-white dark:bg-kite-surface border-y border-x-0 md:border-t md:border-b text-kite-text border-kite-border rounded-none p-2 md:p-4 font-sans mx-auto">
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-10 border-b border-kite-border pb-8">
          <div className="flex items-start space-x-6">
            <button
              onClick={() => setSelectedEntity(null)}
              className="mt-1 p-2 flex items-center justify-center rounded-full hover:bg-kite-bg text-kite-text-light transition-colors"
            >
              <ArrowLeft className="w-4 h-4 md:w-6 md:h-6" />
            </button>
            <div>
              <p className="text-[11px] md:text-[12px] font-medium uppercase tracking-widest text-kite-text-light mb-1">
                {isBusiness ? 'Business Statement' : 'Investor Statement'}
              </p>
              <h3 className="text-[11px] md:text-[12px] font-medium text-kite-text tracking-tight mb-2">
                {name}
              </h3>
              <p className="text-[13px] md:text-[14px] font-medium text-kite-text-light">
                {secondaryName}
              </p>
            </div>
          </div>
          {bankDetails && (
            <div className="mt-3 md:mt-0 bg-kite-bg p-1.5 md:p-5 border-t md:border border-kite-border w-full md:w-auto md:min-w-[250px]">
              <p className="text-[11px] md:text-[12px] font-medium tracking-widest text-kite-text-light uppercase mb-2">
                Current Banking Profile
              </p>
              <p className="font-medium text-kite-text text-[11px] md:text-[12px]">
                {bankDetails.bankName}
              </p>
              <p className="font-mono text-[13px] md:text-[14px] mt-1 text-kite-text">
                A/C: {bankDetails.accountNumber}
              </p>
              <p className="font-mono text-[13px] md:text-[14px] text-kite-text">
                IFSC: {bankDetails.ifscCode}
              </p>
            </div>
          )}
        </div>

        <div className="overflow-x-auto w-full max-w-full">
          <table className="w-full text-left text-[13px] md:text-[14px] min-w-[700px]">
            <thead className="border-b-2 border-black font-medium uppercase text-[11px] md:text-[12px] tracking-wider text-kite-text">
              <tr>
                <th className="py-4 pr-4 w-32">Date</th>
                <th className="py-4 px-4">Description</th>
                <th className="py-4 px-4 text-right">Debit</th>
                <th className="py-4 px-4 text-right">Credit</th>
                <th className="py-4 pl-4 text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-kite-border-soft text-[13px] md:text-[14px]">
              {statementRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="py-12 text-center text-kite-text-light font-medium"
                  >
                    No transactions on record.
                  </td>
                </tr>
              ) : (
                statementRows.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-kite-bg transition-colors group"
                  >
                    <td className="py-4 pr-4 text-kite-text-light whitespace-nowrap font-medium text-[11px] md:text-[12px]">
                      {new Date(row.date).toLocaleDateString('en-IN')}
                    </td>
                    <td className="py-4 px-4 font-medium text-kite-text">
                      {row.description}
                    </td>
                    <td className="py-4 px-4 text-right font-mono font-medium text-kite-text-light">
                      {row.type === 'debit' ? formatINR(row.amount) : ''}
                    </td>
                    <td className="py-4 px-4 text-right font-mono font-medium text-kite-text">
                      {row.type === 'credit' ? formatINR(row.amount) : ''}
                    </td>
                    <td className="py-4 pl-4 text-right font-mono font-medium text-kite-text border-l border-transparent group-hover:border-kite-border">
                      {formatINR(row.balance)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full space-y-8">
      {selectedEntity ? (
        renderStatement()
      ) : (
        <>
          <div className="px-4 md:px-0 flex flex-col md:flex-row justify-between items-start md:items-end gap-2 md:p-4 mb-4 md:mb-8">
            <div>
              <h2 className="text-[11px] md:text-[12px] font-medium text-kite-text tracking-tight">
                Banking Directory
              </h2>
              <p className="text-[13px] md:text-[14px] text-kite-text-light font-medium mt-2">
                Unified statement access for all registered businesses and investors.
              </p>
            </div>
            <div className="relative w-full md:w-80">
              <Search className="w-3.5 h-3.5 md:w-4 md:h-4 absolute left-3 top-1/2 -translate-y-1/2 text-kite-text-light" />
              <input
                type="text"
                placeholder="Search name, ID or bank..."
                className="w-full pl-10 pr-4 py-2 border-b border-black focus:border-kite-blue focus:outline-none transition-shadow font-medium bg-transparent"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          <div className="bg-white dark:bg-kite-surface border-t-2 border-black">
            {allAccounts.length === 0 ? (
              <div className="py-20 text-center">
                <p className="text-kite-text-light font-medium uppercase tracking-widest text-[13px] md:text-[14px]">
                  No accounts found
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto w-full max-w-full">
                <table className="w-full text-left text-[13px] md:text-[14px] min-w-[700px]">
                  <thead className="bg-kite-bg border-b border-kite-border font-medium uppercase text-[11px] md:text-[12px] tracking-wider text-kite-text-light">
                    <tr>
                      <th className="p-2 md:p-4 w-1/4">Entity Name</th>
                      <th className="p-2 md:p-4 w-32">Role</th>
                      <th className="p-4">Bank Details</th>
                      <th className="p-2 md:p-4 text-right w-32">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-kite-border-soft text-[13px] md:text-[14px]">
                    {allAccounts.map((acc) => (
                      <tr
                        key={`${acc.type}-${acc.id}`}
                        className="hover:bg-kite-bg transition-colors cursor-pointer"
                        onClick={() =>
                          setSelectedEntity({ type: acc.type, data: acc.data })
                        }
                      >
                        <td className="p-4">
                          <p className="font-medium text-kite-text">{acc.name}</p>
                          <p className="text-[13px] md:text-[14px] text-kite-text-light mt-1">
                            {acc.subtitle}
                          </p>
                        </td>
                        <td className="p-4">
                          <span
                            className={`px-2 py-1 text-[11px] md:text-[12px] font-medium uppercase tracking-wider rounded-sm ${
                              acc.type === 'business'
                                ? 'bg-black text-white'
                                : 'bg-gray-200 text-kite-text'
                            }`}
                          >
                            {acc.type}
                          </span>
                        </td>
                        <td className="p-4">
                          {acc.bank ? (
                            <div>
                              <p className="font-medium text-kite-text">
                                {acc.bank.bankName}
                              </p>
                              <p className="text-[13px] md:text-[14px] font-mono text-kite-text-light mt-1">
                                {acc.bank.accountNumber}
                              </p>
                            </div>
                          ) : (
                            <span className="text-kite-text-light text-[13px] md:text-[14px]">
                              Not configured
                            </span>
                          )}
                        </td>
                        <td className="p-2 md:p-4 text-right">
                          <span className="text-[13px] md:text-[14px] font-medium text-kite-text border-b border-black pb-0.5 group-hover:border-transparent transition-colors">
                            Statement →
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
