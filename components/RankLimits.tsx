import React, { useState } from 'react';
import { User, UserRank, AppSettings } from '../types';
import { 
  Medal, 
  ShieldCheck, 
  Star, 
  CheckCircle2, 
  Trophy, 
  X, 
  ArrowUpCircle, 
  ArrowDownToLine,
  ChevronLeft, 
  Copy, 
  Camera, 
  UploadCloud,
  FileText,
  CircleHelp,
  Info,
  ChevronRight,
  AlertCircle,
  Landmark
} from 'lucide-react';
import { compressImage, uploadToImgBB } from '../utils';
import { BANK_BINS } from '../constants';

interface RankLimitsProps {
  user: User | null;
  isGlobalProcessing: boolean;
  onBack: () => void;
  onUpgrade: (targetRank: UserRank, amount: number) => Promise<void> | void;
  settings: AppSettings;
}

enum RankView {
  LIST = 'LIST',
  PAYMENT = 'PAYMENT'
}

const RankLimits: React.FC<RankLimitsProps> = ({ user, isGlobalProcessing, onBack, onUpgrade, settings }) => {
  const [view, setView] = useState<RankView>(RankView.LIST);
  const [selectedRank, setSelectedRank] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const ranks = [
    {
      id: 'standard',
      name: 'TIÊU CHUẨN',
      code: 'TIEUCHUAN',
      min: '1.000.000 đ',
      max: '2.000.000 đ',
      limitVal: 2000000,
      icon: <Medal size={24} className="text-gray-500" />,
      features: ['Hạn mức 1 - 2 triệu', 'Duyệt trong 24h'],
    },
    {
      id: 'bronze',
      name: 'ĐỒNG',
      code: 'DONG',
      min: '1.000.000 đ',
      max: '3.000.000 đ',
      limitVal: 3000000,
      icon: <Star size={24} className="text-orange-300" />,
      features: ['Hạn mức 1 - 3 triệu', 'Ưu tiên duyệt lệnh'],
    },
    {
      id: 'silver',
      name: 'BẠC',
      code: 'BAC',
      min: '1.000.000 đ',
      max: '4.000.000 đ',
      limitVal: 4000000,
      icon: <Star size={24} className="text-blue-200" />,
      features: ['Hạn mức 1 - 4 triệu', 'Hỗ trợ 24/7'],
    },
    {
      id: 'gold',
      name: 'VÀNG',
      code: 'VANG',
      min: '1.000.000 đ',
      max: '5.000.000 đ',
      limitVal: 5000000,
      icon: <Medal size={24} className="text-yellow-400" />,
      features: ['Hạn mức 1 - 5 triệu', 'Giảm 10% phí phạt'],
    },
    {
      id: 'diamond',
      name: 'KIM CƯƠNG',
      code: 'KIMCUONG',
      min: '1.000.000 đ',
      max: '10.000.000 đ',
      limitVal: 10000000,
      icon: <ShieldCheck size={24} className="text-blue-400" />,
      features: ['Hạn mức 1 - 10 triệu', 'Duyệt lệnh tức thì'],
    }
  ];

  const currentRankIndex = ranks.findIndex(r => r.id === (user?.rank || 'standard'));

  const handleOpenPayment = (rank: any) => {
    setSelectedRank(rank);
    setView(RankView.PAYMENT);
  };

  const handleConfirmUpgrade = async () => {
    if (selectedRank && !isSubmitting && !isGlobalProcessing) {
      setIsSubmitting(true);
      try {
        const fee = Math.round(selectedRank.limitVal * (settings.UPGRADE_PERCENT / 100));
        await onUpgrade(selectedRank.id as UserRank, fee);
      } catch (e) {
        console.error("Lỗi nâng hạng:", e);
      } finally {
        setIsSubmitting(false);
      }
    }
  };

  const hasPending = !!user?.pendingUpgradeRank;

  if (view === RankView.PAYMENT && selectedRank) {
    const fee = Math.round(selectedRank.limitVal * (settings.UPGRADE_PERCENT / 100));

    return (
      <div className="fixed inset-0 z-[100] bg-black flex flex-col animate-in fade-in slide-in-from-bottom-10 duration-500 overflow-hidden">
        <div className="w-full p-3 flex items-center justify-between bg-black text-white border-b border-white/5 flex-none">
          <div className="flex items-center gap-2">
            <button 
              onClick={() => setView(RankView.LIST)}
              className="w-7 h-7 bg-white/5 rounded-full flex items-center justify-center text-gray-400 hover:text-white transition-all active:scale-90"
            >
              <ChevronLeft size={16} />
            </button>
            <div>
              <h3 className="text-[9px] font-black uppercase tracking-widest leading-none">Phí nâng hạng {selectedRank.name}</h3>
              <p className="text-[6px] font-bold text-gray-500 uppercase mt-0.5 tracking-tighter">THANH TOÁN TRỰC TUYẾN PAYOS</p>
            </div>
          </div>
        </div>

        <div className="flex-1 bg-black px-4 pt-4 pb-4 overflow-y-auto flex flex-col space-y-6 custom-scrollbar">
          {/* Header Comparison */}
          <div className="flex items-center justify-center gap-8 py-4">
            <div className="flex flex-col items-center space-y-2">
              <div className="w-14 h-14 bg-white/5 rounded-2xl flex items-center justify-center text-gray-500 border border-white/5">
                {React.cloneElement(ranks.find(r => r.id === user?.rank)?.icon as React.ReactElement || <ShieldCheck />, { size: 24 })}
              </div>
              <span className="text-[8px] font-black text-gray-500 uppercase tracking-widest">Hiện tại</span>
            </div>
            
            <div className="flex flex-col items-center">
              <div className="w-8 h-8 rounded-full bg-[#ff8c00]/10 flex items-center justify-center text-[#ff8c00] animate-pulse">
                <ArrowUpCircle size={16} />
              </div>
            </div>

            <div className="flex flex-col items-center space-y-2">
              <div className="w-14 h-14 bg-[#ff8c00]/10 rounded-2xl flex items-center justify-center text-[#ff8c00] border border-[#ff8c00]/20 shadow-lg shadow-orange-500/10">
                {React.cloneElement(selectedRank.icon as React.ReactElement, { size: 24 })}
              </div>
              <span className="text-[8px] font-black text-[#ff8c00] uppercase tracking-widest">Mục tiêu</span>
            </div>
          </div>

          <div className="text-center space-y-1">
            <h2 className="text-xl font-black text-white tracking-tighter uppercase">Nâng cấp {selectedRank.name}</h2>
            <p className="text-[8px] font-black text-gray-500 uppercase tracking-[0.3em]">Xác thực giao dịch PayOS</p>
          </div>

          {/* Detailed Summary Card */}
          <div className="bg-[#111111] w-full rounded-3xl p-6 border border-white/5 space-y-5 shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 right-0 p-3">
              <div className="flex items-center gap-1 bg-green-500/10 px-2 py-0.5 rounded-full border border-green-500/20">
                <div className="w-1 h-1 bg-green-500 rounded-full animate-pulse"></div>
                <span className="text-[6px] font-black text-green-500 uppercase tracking-tighter">Tự động</span>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex justify-between items-center border-b border-white/5 pb-4">
                <div className="space-y-1">
                  <span className="text-[8px] font-black text-gray-500 uppercase tracking-widest">Hạn mức mới</span>
                  <p className="text-sm font-black text-white">{selectedRank.max}</p>
                </div>
                <div className="text-right space-y-1">
                  <span className="text-[8px] font-black text-gray-500 uppercase tracking-widest">Phí dịch vụ</span>
                  <p className="text-sm font-black text-white">{settings.UPGRADE_PERCENT}%</p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">Tạm tính</span>
                  <span className="text-[11px] font-black text-white">{fee.toLocaleString()} đ</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[9px] font-black text-gray-400 uppercase tracking-widest">VAT (0%)</span>
                  <span className="text-[11px] font-black text-white">0 đ</span>
                </div>
                <div className="pt-4 border-t border-white/5 flex justify-between items-center">
                  <span className="text-[10px] font-black text-white uppercase tracking-[0.2em]">Tổng thanh toán</span>
                  <span className="text-2xl font-black text-[#ff8c00] drop-shadow-[0_0_15px_rgba(255,140,0,0.3)]">
                    {fee.toLocaleString()} đ
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Security Banner */}
          <div className="bg-white/5 rounded-2xl p-4 border border-white/5 flex items-start gap-4">
            <div className="w-10 h-10 bg-[#ff8c00]/10 rounded-xl flex items-center justify-center text-[#ff8c00] shrink-0">
              <ShieldCheck size={20} />
            </div>
            <div className="space-y-1">
              <h4 className="text-[9px] font-black text-white uppercase tracking-widest">Bảo mật giao dịch</h4>
              <p className="text-[7px] font-bold text-gray-500 leading-relaxed uppercase tracking-tight">
                Hệ thống sử dụng cổng thanh toán PayOS. Thông tin của bạn được mã hóa đầu cuối và hạng sẽ được cập nhật ngay lập tức sau khi thanh toán.
              </p>
            </div>
          </div>
        </div>

        <div className="p-4 bg-black border-t border-white/5">
          <button
            disabled={isSubmitting || isGlobalProcessing}
            onClick={handleConfirmUpgrade}
            className="w-full py-4 rounded-2xl bg-[#ff8c00] text-black font-black text-[11px] uppercase tracking-[0.2em] transition-all shadow-xl shadow-orange-950/20 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting || isGlobalProcessing ? 'ĐANG XỬ LÝ...' : 'THANH TOÁN QUA PAYOS'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-black px-4 flex flex-col animate-in fade-in duration-500 overflow-hidden">
      <div className="flex items-center justify-between px-1 py-4 flex-none">
        <div className="flex items-center gap-2">
          <button 
            onClick={onBack}
            className="w-7 h-7 bg-[#111111] border border-white/5 rounded-full flex items-center justify-center text-white active:scale-90 transition-all"
          >
            <X size={14} />
          </button>
          <h2 className="text-base font-black text-white tracking-tighter uppercase">Hạng & Hạn mức</h2>
        </div>
        <button 
          onClick={() => setShowHelp(!showHelp)}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-all ${showHelp ? 'bg-[#ff8c00] text-black shadow-lg shadow-orange-500/20' : 'bg-white/5 text-gray-500'}`}
        >
          <CircleHelp size={16} />
        </button>
      </div>

      {showHelp && (
        <div className="bg-[#ff8c00]/5 border border-[#ff8c00]/20 rounded-2xl p-5 mb-3 animate-in fade-in zoom-in duration-300 space-y-4 flex-none">
           <div className="flex items-center gap-3">
              <Info size={18} className="text-[#ff8c00]" />
              <span className="text-[14px] font-black text-[#ff8c00] uppercase tracking-widest">Quy định nâng hạng</span>
           </div>
           <div className="grid grid-cols-1 gap-4">
              <div className="flex gap-3">
                <div className="w-6 h-6 bg-[#ff8c00] rounded-full flex items-center justify-center shrink-0 font-black text-[12px] text-black">1</div>
                <p className="text-[12px] font-bold text-gray-300 leading-relaxed">Nâng hạng giúp tăng hạn mức vay tối đa, ưu tiên xét duyệt lệnh và nhận các đặc quyền riêng.</p>
              </div>
              <div className="flex gap-3">
                <div className="w-6 h-6 bg-[#ff8c00] rounded-full flex items-center justify-center shrink-0 font-black text-[12px] text-black">2</div>
                <p className="text-[12px] font-bold text-gray-300 leading-relaxed">Phí nâng hạng được tính cố định là {settings.UPGRADE_PERCENT}% dựa trên hạn mức tối đa của cấp bậc mục tiêu.</p>
              </div>
              <div className="flex gap-3">
                <div className="w-6 h-6 bg-[#ff8c00] rounded-full flex items-center justify-center shrink-0 font-black text-[12px] text-black">3</div>
                <p className="text-[12px] font-bold text-gray-300 leading-relaxed">Sau khi gửi yêu cầu, vui lòng đợi hệ thống kiểm tra và phê duyệt trong vòng 5-15 phút.</p>
              </div>
           </div>
        </div>
      )}

      <div className="flex-1 flex flex-col gap-2 pb-4 overflow-hidden">
        {ranks.map((rank, idx) => {
          const isCurrent = user?.rank === rank.id;
          const isTargetPending = user?.pendingUpgradeRank === rank.id;
          const isHigherRank = idx > currentRankIndex;

          return (
            <div 
              key={rank.id}
              className={`flex-1 min-h-0 bg-[#111111] rounded-xl p-3 relative transition-all duration-300 border flex flex-col justify-center ${
                isCurrent ? 'border-[#ff8c00] shadow-[0_0_15px_rgba(255,140,0,0.1)]' : 'border-white/5'
              } ${!isCurrent && (currentRankIndex === ranks.length - 1 || hasPending) ? 'opacity-40' : 'opacity-100'}`}
            >
              {(isCurrent || isTargetPending) && (
                <div className={`absolute right-3 top-2 text-[6px] font-black px-2 py-0.5 rounded-full tracking-widest uppercase ${
                  isCurrent ? 'bg-[#ff8c00] text-black' : 'bg-blue-500 text-white'
                }`}>
                  {isCurrent ? 'Hiện tại' : 'Đang duyệt'}
                </div>
              )}

              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-white/5 rounded-lg flex items-center justify-center shrink-0">
                  {React.cloneElement(rank.icon as React.ReactElement, { size: 16 })}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-sm font-black text-white leading-tight tracking-tight uppercase">{rank.name}</h3>
                    <span className="text-[7px] font-black text-[#ff8c00] tracking-widest">{rank.max}</span>
                  </div>
                  <div className="flex gap-2 mt-0.5">
                    {rank.features.slice(0, 2).map((feature, fIdx) => (
                      <div key={fIdx} className="flex items-center gap-1">
                        <CheckCircle2 size={6} className={isCurrent ? 'text-[#ff8c00]' : 'text-gray-600'} />
                        <span className="text-[7px] font-bold text-gray-500 whitespace-nowrap">{feature}</span>
                      </div>
                    ))}
                  </div>
                </div>
                
                {isHigherRank && !hasPending && (
                  <button 
                    onClick={() => handleOpenPayment(rank)}
                    className="bg-[#ff8c00] text-black font-black px-3 py-2 rounded-lg flex items-center gap-1.5 shadow-lg shadow-orange-950/20 active:scale-95 transition-all text-[7px] uppercase tracking-widest"
                  >
                    <ArrowUpCircle size={10} />
                    NÂNG CẤP
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default RankLimits;