import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import PayOS from "@payos/node";

// Only try to load .env file if we're not in production (Vercel provides env vars directly)
if (process.env.NODE_ENV !== "production") {
  const envPath = path.resolve(process.cwd(), ".env");
  dotenv.config({ path: envPath });
}

const CONFIG_PATH = path.resolve(process.cwd(), "config.json");

const loadConfig = () => {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    }
  } catch (e) {
    console.error("[CONFIG] Failed to load config.json:", e);
  }
  return {};
};

const saveConfig = (newConfig: any) => {
  try {
    const currentConfig = loadConfig();
    const updatedConfig = { ...currentConfig, ...newConfig };

    // Parse numeric fields if they are present and not empty
    const numericFields = ['PRE_DISBURSEMENT_FEE', 'MAX_EXTENSIONS', 'UPGRADE_PERCENT', 'FINE_RATE', 'MAX_FINE_PERCENT', 'MAX_LOAN_PER_CYCLE', 'MIN_SYSTEM_BUDGET', 'MAX_SINGLE_LOAN_AMOUNT'];
    numericFields.forEach(field => {
      if (updatedConfig[field] !== undefined && updatedConfig[field] !== '') {
        const val = Number(updatedConfig[field]);
        if (!isNaN(val)) {
          updatedConfig[field] = val;
        }
      }
    });

    fs.writeFileSync(CONFIG_PATH, JSON.stringify(updatedConfig, null, 2), "utf8");
    return true;
  } catch (e) {
    console.error("[CONFIG] Failed to save config.json:", e);
    return false;
  }
};

const config = loadConfig();

let SUPABASE_URL = config.SUPABASE_URL || process.env.SUPABASE_URL || "";
let SUPABASE_KEY = config.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const JWT_SECRET = process.env.JWT_SECRET || "ndv-money-secret-key-2026";
const ADMIN_PHONE = process.env.ADMIN_PHONE || '0877203996';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '119011Ngon';

// PayOS Initialization helper
let payosInstance: any = null;
const getPayos = async () => {
  if (payosInstance) return payosInstance;
  try {
    // 1. Try to get keys from multiple sources
    // Priority: Global config object > config.json > process.env
    const fileConfig = loadConfig();
    
    let clientId = config.PAYOS_CLIENT_ID || fileConfig.PAYOS_CLIENT_ID || process.env.PAYOS_CLIENT_ID || "";
    let apiKey = config.PAYOS_API_KEY || fileConfig.PAYOS_API_KEY || process.env.PAYOS_API_KEY || "";
    let checksumKey = config.PAYOS_CHECKSUM_KEY || fileConfig.PAYOS_CHECKSUM_KEY || process.env.PAYOS_CHECKSUM_KEY || "";
    
    // 2. If keys are still missing, try loading from Supabase
    if (!clientId || !apiKey || !checksumKey) {
      const client = initSupabase();
      if (client) {
        console.log("[PAYOS] Keys missing from config/env, attempting to load from Supabase...");
        const dbSettings = await loadSystemSettings(client);
        clientId = clientId || dbSettings.PAYOS_CLIENT_ID || "";
        apiKey = apiKey || dbSettings.PAYOS_API_KEY || "";
        checksumKey = checksumKey || dbSettings.PAYOS_CHECKSUM_KEY || "";
      }
    }
    
    if (!clientId || !apiKey || !checksumKey) {
      const missing = [];
      if (!clientId) missing.push("Client ID");
      if (!apiKey) missing.push("API Key");
      if (!checksumKey) missing.push("Checksum Key");
      
      console.warn(`[PAYOS] Missing configuration keys: ${missing.join(", ")}`);
      return null;
    }

    // 3. Aggressive search for the constructor/factory
    // Some environments/build tools handle ESM/CJS interop differently
    let Target: any = PayOS;
    let instance: any = null;

    const tryInstantiate = (Ctor: any) => {
      if (!Ctor) return null;
      
      // If it's a class or function
      if (typeof Ctor === 'function') {
        try {
          // Try as constructor
          const inst = new Ctor(clientId, apiKey, checksumKey);
          if (inst && typeof inst.createPaymentLink === 'function') return inst;
        } catch (e) {
          try {
            // Try as factory function
            const res = Ctor(clientId, apiKey, checksumKey);
            if (res && typeof res.createPaymentLink === 'function') return res;
          } catch (e2) {}
        }
      }
      
      // If it's an object with the instance already (unlikely but possible with some wrappers)
      if (Ctor && typeof Ctor.createPaymentLink === 'function') return Ctor;
      
      return null;
    };

    // Try various common export patterns
    instance = tryInstantiate(Target);
    if (!instance && Target?.default) instance = tryInstantiate(Target.default);
    if (!instance && Target?.PayOS) instance = tryInstantiate(Target.PayOS);
    if (!instance && Target?.default?.PayOS) instance = tryInstantiate(Target.default.PayOS);

    // Last resort: try to require it dynamically if possible (for CJS interop)
    if (!instance) {
      try {
        const { createRequire } = await import('module');
        const require = createRequire(import.meta.url);
        const PayOSCJS = require('@payos/node');
        instance = tryInstantiate(PayOSCJS);
        if (!instance && PayOSCJS?.default) instance = tryInstantiate(PayOSCJS.default);
      } catch (e) {}
    }

    if (!instance) {
      console.error("[PAYOS] Could not find a valid PayOS constructor or instance in the module.");
      return null;
    }

    payosInstance = instance;
    console.log("[PAYOS] Initialized successfully.");
    return payosInstance;
  } catch (e) {
    console.error("[PAYOS] Critical initialization error:", e);
    return null;
  }
};

const isValidUrl = (url: string) => {
  if (!url) return false;
  try {
    new URL(url);
    return true;
  } catch (e) {
    return false;
  }
};

const isPlaceholder = (val: string) => 
  !val || val.includes("your-project-id") || val.includes("your-service-role-key") || val === "https://your-project-id.supabase.co";

// Helper to load system settings from Supabase
const loadSystemSettings = async (client: any) => {
  try {
    if (!client) return {};
    const { data, error } = await client.from('config').select('key, value');
    if (error) throw error;
    
    const settings: any = {};
    data.forEach((item: any) => {
      // Include all system settings keys
      const systemKeys = [
        'PAYMENT_ACCOUNT', 'PRE_DISBURSEMENT_FEE', 'MAX_EXTENSIONS', 
        'UPGRADE_PERCENT', 'FINE_RATE', 'MAX_FINE_PERCENT', 
        'MAX_LOAN_PER_CYCLE', 'MIN_SYSTEM_BUDGET', 'MAX_SINGLE_LOAN_AMOUNT',
        'IMGBB_API_KEY', 'PAYOS_CLIENT_ID', 'PAYOS_API_KEY', 'PAYOS_CHECKSUM_KEY'
      ];
      if (systemKeys.includes(item.key)) {
        settings[item.key] = item.value;
      }
    });
    return settings;
  } catch (e) {
    console.error("[CONFIG] Failed to load settings from Supabase:", e);
    return {};
  }
};

// Helper to save system settings to Supabase
const saveSystemSettings = async (client: any, newSettings: any) => {
  try {
    if (!client) return false;
    
    const upserts = Object.entries(newSettings).map(([key, value]) => ({
      key,
      value
    }));
    
    if (upserts.length === 0) return true;
    
    const { error } = await client.from('config').upsert(upserts, { onConflict: 'key' });
    if (error) throw error;
    return true;
  } catch (e) {
    console.error("[CONFIG] Failed to save settings to Supabase:", e);
    return false;
  }
};

const app = express();
const router = express.Router();
let supabase: any = null;

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// Mount router at both root and /api to handle both local and Vercel environments
// When used as a sub-app in server.ts, it will be mounted at /api, 
// so requests to /api/data will reach here as /data.
app.use("/api", router);
app.use("/", router);

// Helper to safely stringify data that might contain BigInt
const safeJsonStringify = (data: any) => {
  return JSON.stringify(data, (key, value) =>
    typeof value === 'bigint' ? value.toString() : value
  );
};

// Helper to send JSON response safely
const sendSafeJson = (res: express.Response, data: any, status = 200) => {
  try {
    const json = safeJsonStringify(data);
    res.status(status).set('Content-Type', 'application/json').send(json);
  } catch (e: any) {
    console.error("[API ERROR] Failed to serialize JSON:", e);
    res.status(500).json({
      error: "Lỗi serialization",
      message: "Không thể chuyển đổi dữ liệu sang JSON: " + e.message
    });
  }
};

// Safe initialization function
const initSupabase = (force = false) => {
  if (supabase && !force) return supabase;

  const config = loadConfig();
  const url = config.SUPABASE_URL || process.env.SUPABASE_URL || "";
  const key = config.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "";

  console.log(`[API] Attempting to initialize Supabase. URL present: ${!!url}, Key present: ${!!key}`);

  if (url && key && isValidUrl(url) && !isPlaceholder(url) && !isPlaceholder(key)) {
    try {
      supabase = createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      });
      console.log("[API] Supabase client initialized successfully.");
      return supabase;
    } catch (e) {
      console.error("[API] Supabase init error:", e);
      return null;
    }
  }
  console.warn("[API] Supabase credentials missing or invalid.");
  return null;
};

// Initialize once at module level
initSupabase();

const STORAGE_LIMIT_MB = 45; // Virtual limit for demo purposes

// Debug middleware to log incoming requests
router.use((req, res, next) => {
  console.log(`[API DEBUG] ${req.method} ${req.url}`);
  next();
});

// Middleware to check Supabase configuration
router.use((req, res, next) => {
  // Allow health checks without Supabase
  // In Express v5, req.path is relative to the mount point.
  // We check for both relative and absolute paths to be safe.
  const isHealthRoute = 
    req.path === '/api-health' || 
    req.path === '/supabase-status' || 
    req.originalUrl === '/api/api-health' || 
    req.originalUrl === '/api/supabase-status';

  if (isHealthRoute) return next();
  
  const client = initSupabase();

  if (!client) {
    return res.status(500).json({
      error: "Cấu hình Supabase không hợp lệ",
      message: "Hệ thống chưa được cấu hình Supabase URL hoặc Service Role Key trên Vercel. Vui lòng kiểm tra Settings -> Environment Variables."
    });
  }
  next();
});

// Authentication Middleware
const authenticateToken = (req: any, res: any, next: any) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    // Allow login and register without token
    if (req.path === '/login' || req.path === '/register' || req.path === '/api-health' || req.path === '/supabase-status') {
      return next();
    }
    return res.status(401).json({ error: "Yêu cầu xác thực" });
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) return res.status(403).json({ error: "Token không hợp lệ hoặc đã hết hạn" });
    req.user = user;
    next();
  });
};

// Apply auth middleware to all routes except login/register/health
router.use((req, res, next) => {
  const publicRoutes = ['/login', '/register', '/api-health', '/supabase-status', '/keep-alive', '/payos/webhook'];
  if (publicRoutes.includes(req.path)) {
    return next();
  }
  authenticateToken(req, res, next);
});

// PayOS Endpoints
router.post("/payos/create-payment-link", authenticateToken, async (req: any, res: any) => {
  const { amount, description, returnUrl, cancelUrl } = req.body;
  try {
    const payos = await getPayos();
    if (!payos) {
      // Check why it's not available
      const fileConfig = loadConfig();
      const clientId = config.PAYOS_CLIENT_ID || fileConfig.PAYOS_CLIENT_ID || process.env.PAYOS_CLIENT_ID || "";
      const apiKey = config.PAYOS_API_KEY || fileConfig.PAYOS_API_KEY || process.env.PAYOS_API_KEY || "";
      const checksumKey = config.PAYOS_CHECKSUM_KEY || fileConfig.PAYOS_CHECKSUM_KEY || process.env.PAYOS_CHECKSUM_KEY || "";
      
      let msg = "PayOS chưa được cấu hình đúng.";
      if (!clientId || !apiKey || !checksumKey) {
        msg = "Thiếu thông tin cấu hình PayOS (Client ID, API Key hoặc Checksum Key). Vui lòng thiết lập trong Admin Panel.";
      } else {
        msg = "Không thể khởi tạo kết nối với PayOS. Vui lòng kiểm tra lại tính chính xác của các khóa API.";
      }
      
      return res.status(503).json({ message: msg });
    }

    // PayOS orderCode must be a number
    const orderCode = Date.now();
    const body = {
      orderCode,
      amount: Number(amount),
      description: description.substring(0, 25), // PayOS description limit is 25 chars
      returnUrl,
      cancelUrl,
    };
    
    const paymentLinkResponse = await payos.createPaymentLink(body);
    res.json(paymentLinkResponse);
  } catch (error: any) {
    console.error("PayOS Create Payment Link Error:", error);
    res.status(500).json({ message: error.message || "Lỗi tạo link thanh toán" });
  }
});

// Webhook for PayOS
router.post("/payos/webhook", async (req: any, res: any) => {
  const webhookData = req.body;
  
  // Handle Webhook Confirmation from PayOS Dashboard
  if (webhookData && webhookData.webhookUrl) {
    console.log("[PayOS Webhook] Confirmation request received for:", webhookData.webhookUrl);
    return res.json({ success: true, message: "Webhook confirmed" });
  }

  try {
    // Verify Webhook Signature for security
    try {
      const payos = await getPayos();
      if (!payos) throw new Error("PayOS không khả dụng");
      payos.verifyPaymentWebhookData(webhookData);
    } catch (e) {
      console.error("PayOS Webhook Signature Verification Failed:", e);
      return res.status(400).json({ message: "Invalid signature" });
    }

    if (webhookData.code === "00" && webhookData.data) {
      const { orderCode, amount, description } = webhookData.data;
      console.log(`[PayOS Webhook] Payment successful for order ${orderCode}, amount ${amount}, desc: ${description}`);
      
      const supabase = initSupabase();
      if (!supabase) throw new Error("Supabase not initialized");

      // Load system settings for fees
      const settings = await loadSystemSettings(supabase);
      const preDisbursementFee = Number(settings.PRE_DISBURSEMENT_FEE || 0) / 100;

      // Handle Loan Settlement
      if (description.startsWith("TT-") || description.startsWith("GH-") || description.startsWith("TTMP-")) {
        // Correctly extract loanId even if it contains hyphens (e.g. TT-ABCD-1234)
        const loanId = description.substring(description.indexOf("-") + 1);
        const type = description.startsWith("TT-") ? "ALL" : (description.startsWith("GH-") ? "PRINCIPAL" : "PARTIAL");
        
        const { data: loan, error: loanError } = await supabase.from('loans').select('*').eq('id', loanId).single();
        if (!loanError && loan) {
          const { data: user, error: userError } = await supabase.from('users').select('*').eq('id', loan.userId).single();
          if (userError || !user) throw new Error("User not found");

          // Load current config for budget and profit
          const { data: configData } = await supabase.from('config').select('key, value');
          const config: any = {};
          configData?.forEach((item: any) => config[item.key] = item.value);

          let newBudget = Number(config.budget || 0);
          let newLoanProfit = Number(config.loanProfit || 0);
          let newMonthlyStats = Array.isArray(config.monthlyStats) ? [...config.monthlyStats] : [];

          const updateProfit = (profitAmount: number) => {
            if (profitAmount <= 0) return;
            newLoanProfit += profitAmount;
            const now = new Date();
            const monthKey = `${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()}`;
            const existingIdx = newMonthlyStats.findIndex((s: any) => s.month === monthKey);
            if (existingIdx !== -1) {
              const stat = { ...newMonthlyStats[existingIdx] };
              stat.loanProfit += profitAmount;
              stat.totalProfit = stat.rankProfit + stat.loanProfit;
              newMonthlyStats[existingIdx] = stat;
            } else {
              newMonthlyStats = [{ month: monthKey, rankProfit: 0, loanProfit: profitAmount, totalProfit: profitAmount }, ...newMonthlyStats].slice(0, 6);
            }
          };

          let updatedLoan: any = { ...loan, updatedAt: Date.now() };
          let nextLoan: any = null;
          let updatedUser: any = { ...user, updatedAt: Date.now() };

          if (type === 'PRINCIPAL') {
            // Vay Gốc (Gia hạn)
            newBudget += ((loan.amount * preDisbursementFee) + (loan.fine || 0));
            updateProfit((loan.amount * preDisbursementFee) + (loan.fine || 0));
            
            updatedUser.rankProgress = Math.min(10, (user.rankProgress || 0) + 1);
            
            // Mark current as settled
            updatedLoan.status = 'ĐÃ TẤT TOÁN';
            
            // Create next cycle loan
            const nextCount = (loan.principalPaymentCount || 0) + 1;
            const nextExtensionCount = (loan.extensionCount || 0) + 1;
            const idParts = loan.id.split('-');
            const baseId = `${idParts[0]}-${idParts[1]}`;
            const newId = `${baseId}-GH-${nextCount}`;

            // Calculate new due date (next month)
            const [d, m, y] = loan.date.split('/').map(Number);
            const currentDueDate = new Date(y, m - 1, d);
            const nextCycleDate = new Date(currentDueDate.getFullYear(), currentDueDate.getMonth() + 1, 1);
            const newDateStr = `${nextCycleDate.getDate().toString().padStart(2, '0')}/${(nextCycleDate.getMonth() + 1).toString().padStart(2, '0')}/${nextCycleDate.getFullYear()}`;

            nextLoan = {
              ...loan,
              id: newId,
              status: 'ĐANG NỢ',
              date: newDateStr,
              amount: loan.amount,
              principalPaymentCount: nextCount,
              extensionCount: nextExtensionCount,
              billImage: null,
              settlementType: null,
              partialAmount: null,
              fine: 0,
              updatedAt: Date.now()
            };
          } else if (type === 'PARTIAL') {
            // Tất toán 1 phần
            const pAmount = amount; // Use actual paid amount from PayOS
            const remainingPrincipal = Math.max(0, loan.amount - pAmount);
            newBudget += (pAmount + (remainingPrincipal * preDisbursementFee) + (loan.fine || 0));
            updateProfit((loan.amount * preDisbursementFee) + (loan.fine || 0)); // Fee on total as per App.tsx logic
            
            updatedUser.balance = Math.min(user.totalLimit, user.balance + pAmount);
            updatedUser.rankProgress = Math.min(10, (user.rankProgress || 0) + 1);

            // Mark current as settled
            updatedLoan.status = 'ĐÃ TẤT TOÁN';

            // Create next cycle loan with remaining amount
            const nextCount = (loan.principalPaymentCount || 0) + 1;
            const idParts = loan.id.split('-');
            const baseId = `${idParts[0]}-${idParts[1]}`;
            const newId = `${baseId}-TTMP-${nextCount}`;

            const [d, m, y] = loan.date.split('/').map(Number);
            const currentDueDate = new Date(y, m - 1, d);
            const nextCycleDate = new Date(currentDueDate.getFullYear(), currentDueDate.getMonth() + 1, 1);
            const newDateStr = `${nextCycleDate.getDate().toString().padStart(2, '0')}/${(nextCycleDate.getMonth() + 1).toString().padStart(2, '0')}/${nextCycleDate.getFullYear()}`;

            nextLoan = {
              ...loan,
              id: newId,
              status: 'ĐANG NỢ',
              date: newDateStr,
              amount: remainingPrincipal,
              principalPaymentCount: nextCount,
              billImage: null,
              settlementType: null,
              partialAmount: null,
              fine: 0,
              updatedAt: Date.now()
            };
          } else {
            // Tất cả
            newBudget += (loan.amount + (loan.fine || 0));
            updateProfit(loan.fine || 0);

            updatedUser.balance = Math.min(user.totalLimit, user.balance + loan.amount);
            updatedUser.rankProgress = Math.min(10, (user.rankProgress || 0) + 1);

            updatedLoan.status = 'ĐÃ TẤT TOÁN';
          }

          // Persist all changes
          await supabase.from('loans').upsert(updatedLoan);
          if (nextLoan) await supabase.from('loans').insert(nextLoan);
          await supabase.from('users').upsert(updatedUser);
          
          const configUpserts = [
            { key: 'budget', value: newBudget },
            { key: 'loanProfit', value: newLoanProfit },
            { key: 'monthlyStats', value: newMonthlyStats }
          ];
          await supabase.from('config').upsert(configUpserts, { onConflict: 'key' });
          
          // Add notification
          await supabase.from('notifications').insert({
            userId: loan.userId,
            title: 'Thanh toán thành công',
            message: `Khoản vay #${loanId} đã được thanh toán thành công qua PayOS.`,
            type: 'SYSTEM',
            read: false,
            createdAt: Date.now()
          });

          // Emit real-time updates via Socket.io if available
          const io = req.app.get("io");
          if (io) {
            io.to(`user_${loan.userId}`).emit("user_updated", updatedUser);
            io.to(`user_${loan.userId}`).emit("loan_updated", updatedLoan);
            if (nextLoan) io.to(`user_${loan.userId}`).emit("loan_updated", nextLoan);
            io.to("admin").emit("sync_completed", { users: [updatedUser], loans: nextLoan ? [updatedLoan, nextLoan] : [updatedLoan] });
            io.emit("config_updated", configUpserts);
          }
        }
      }
      
      // Handle Rank Upgrade
      if (description.startsWith("HANG-")) {
        const parts = description.split("-");
        // Format: HANG-userId-targetRank (e.g. HANG-USER-1234-GOLD)
        // userId might contain hyphens, so we take everything between the first and last hyphen
        const targetRank = parts[parts.length - 1];
        const userId = parts.slice(1, parts.length - 1).join("-");
        const upgradeFee = amount;
        
        const { data: user, error: userError } = await supabase.from('users').select('*').eq('id', userId).single();
        if (!userError && user) {
          // Update User Rank and Limit
          let newLimit = user.totalLimit;
          if (targetRank === 'bronze') newLimit = 3000000;
          else if (targetRank === 'silver') newLimit = 10000000;
          else if (targetRank === 'gold') newLimit = 20000000;
          else if (targetRank === 'diamond') newLimit = 50000000;

          const updatedUser = {
            ...user,
            rank: targetRank,
            totalLimit: newLimit,
            balance: user.balance + (newLimit - user.totalLimit),
            pendingUpgradeRank: null,
            updatedAt: Date.now()
          };
          await supabase.from('users').upsert(updatedUser);

          // Update Profits
          const { data: configData } = await supabase.from('config').select('key, value');
          const config: any = {};
          configData?.forEach((item: any) => config[item.key] = item.value);

          let newRankProfit = Number(config.rankProfit || 0) + upgradeFee;
          let newMonthlyStats = Array.isArray(config.monthlyStats) ? [...config.monthlyStats] : [];
          
          const now = new Date();
          const monthKey = `${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()}`;
          const existingIdx = newMonthlyStats.findIndex((s: any) => s.month === monthKey);
          if (existingIdx !== -1) {
            const stat = { ...newMonthlyStats[existingIdx] };
            stat.rankProfit += upgradeFee;
            stat.totalProfit = stat.rankProfit + stat.loanProfit;
            newMonthlyStats[existingIdx] = stat;
          } else {
            newMonthlyStats = [{ month: monthKey, rankProfit: upgradeFee, loanProfit: 0, totalProfit: upgradeFee }, ...newMonthlyStats].slice(0, 6);
          }

          const configUpserts = [
            { key: 'rankProfit', value: newRankProfit },
            { key: 'monthlyStats', value: newMonthlyStats }
          ];
          await supabase.from('config').upsert(configUpserts, { onConflict: 'key' });
          
          // Add notification
          await supabase.from('notifications').insert({
            userId: user.id,
            title: 'Nâng hạng thành công',
            message: `Tài khoản của bạn đã được nâng lên hạng ${targetRank.toUpperCase()} thành công qua PayOS. Hạn mức mới: ${newLimit.toLocaleString()} đ`,
            type: 'SYSTEM',
            read: false,
            createdAt: Date.now()
          });

          // Emit real-time updates
          const io = req.app.get("io");
          if (io) {
            io.to(`user_${user.id}`).emit("user_updated", updatedUser);
            io.to("admin").emit("sync_completed", { users: [updatedUser] });
            io.emit("config_updated", configUpserts);
          }
        }
      }
    }
    
    res.json({ success: true });
  } catch (error: any) {
    console.error("PayOS Webhook Error:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
});

// Helper to estimate JSON size in MB
const getStorageUsage = (data: any) => {
  try {
    const str = safeJsonStringify(data);
    return (Buffer.byteLength(str, 'utf8') / (1024 * 1024));
  } catch (e) {
    console.error("Error calculating storage usage:", e);
    return 0;
  }
};

let isCleaningUp = false;

// Auto-cleanup task: Delete old notifications and loans efficiently
const autoCleanupStorage = async () => {
  const client = initSupabase();
  if (!client || isCleaningUp) return;
  
  isCleaningUp = true;
  try {
    console.log("[Cleanup] Starting storage cleanup...");
    const now = new Date();
    
    // 1. Cleanup Notifications: Delete all but the 10 most recent per user
    const { data: allNotifs, error: fetchError } = await client.from('notifications')
      .select('id, userId')
      .order('id', { ascending: false });
    
    if (fetchError) throw fetchError;

    if (allNotifs && allNotifs.length > 0) {
      const userNotifCounts: Record<string, number> = {};
      const idsToDelete: string[] = [];
      
      for (const notif of allNotifs) {
        userNotifCounts[notif.userId] = (userNotifCounts[notif.userId] || 0) + 1;
        if (userNotifCounts[notif.userId] > 3) {
          idsToDelete.push(notif.id);
        }
      }
      
      if (idsToDelete.length > 0) {
        for (let i = 0; i < idsToDelete.length; i += 100) {
          const chunk = idsToDelete.slice(i, i + 100);
          await client.from('notifications').delete().in('id', chunk);
        }
        console.log(`[Cleanup] Deleted ${idsToDelete.length} old notifications`);
      }
    }

    // 2. Cleanup Loans: Delete Rejected and Settled (>3d)
    // This mechanism keeps the database clean by removing old history
    // Rejected loans are deleted after 3 days
    // Settled loans are deleted after 3 days to save storage space
    const threeDaysAgo = now.getTime() - (3 * 24 * 60 * 60 * 1000);

    const { error: err1 } = await client.from('loans')
      .delete()
      .eq('status', 'BỊ TỪ CHỐI')
      .lt('updatedAt', threeDaysAgo);
    
    const { error: err2 } = await client.from('loans')
      .delete()
      .eq('status', 'ĐÃ TẤT TOÁN')
      .lt('updatedAt', threeDaysAgo);

    if (err1 || err2) console.error("[Cleanup] Error deleting old loans:", JSON.stringify(err1 || err2));
    
    console.log("[Cleanup] Storage cleanup completed.");
  } catch (e) {
    console.error("Lỗi auto-cleanup:", e);
  } finally {
    isCleaningUp = false;
  }
};

// Keep-Alive function to prevent Supabase from pausing
export const keepAliveSupabase = async () => {
  const client = initSupabase();
  if (!client) return;
  try {
    console.log("[Keep-Alive] Pinging Supabase to prevent project pausing...");
    // Perform a simple query to keep the project active
    const { error } = await client.from('users').select('id').limit(1);
    if (error) throw error;
    
    // Save the last success timestamp in the config table
    await client.from('config').upsert({ key: 'lastKeepAlive', value: new Date().toISOString() }, { onConflict: 'key' });
    
    console.log("[Keep-Alive] Supabase ping successful.");
    return true;
  } catch (e: any) {
    console.error("[Keep-Alive] Supabase ping failed:", e.message || e);
    return false;
  }
};

// Supabase Status check for Admin
router.get("/supabase-status", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) {
      return res.json({ 
        connected: false, 
        error: "Chưa cấu hình Supabase hoặc URL không hợp lệ. Vui lòng kiểm tra biến môi trường." 
      });
    }
    
    // Use a more standard count query
    const { error } = await client.from('users').select('*', { count: 'exact', head: true });
    
    if (error) {
      console.error("Supabase connection error details:", JSON.stringify(error));
      return res.json({ 
        connected: false, 
        error: `Lỗi kết nối Supabase: ${error.message} (${error.code})` 
      });
    }
    
    res.json({ connected: true, message: "Kết nối Supabase ổn định" });
  } catch (e: any) {
    console.error("Critical error in /supabase-status:", e);
    res.json({ connected: false, error: `Lỗi hệ thống: ${e.message}` });
  }
});

// Keep-Alive endpoint for external services
router.get("/keep-alive", async (req, res) => {
  console.log(`[KEEP-ALIVE] Received ping at ${new Date().toISOString()} from ${req.ip}`);
  const success = await keepAliveSupabase();
  if (success) {
    const timestamp = new Date().toISOString();
    const io = req.app.get("io");
    if (io) {
      console.log(`[KEEP-ALIVE] Emitting supabase_ping to admin room`);
      io.to("admin").emit("supabase_ping", { timestamp });
    }
    res.json({ status: "ok", message: "Supabase keep-alive successful", timestamp });
  } else {
    console.error(`[KEEP-ALIVE] Supabase keep-alive failed`);
    res.status(500).json({ status: "error", message: "Supabase keep-alive failed" });
  }
});

// API Routes
router.get("/settings", async (req, res) => {
  const client = initSupabase();
  const config = loadConfig();
  const dbSettings = await loadSystemSettings(client);
  
  // Merge: Supabase settings override file settings
  const merged = {
    SUPABASE_URL: config.SUPABASE_URL || "",
    SUPABASE_SERVICE_ROLE_KEY: config.SUPABASE_SERVICE_ROLE_KEY || "",
    IMGBB_API_KEY: dbSettings.IMGBB_API_KEY || config.IMGBB_API_KEY || "",
    PAYMENT_ACCOUNT: dbSettings.PAYMENT_ACCOUNT || config.PAYMENT_ACCOUNT || { bankName: "", bankBin: "", accountNumber: "", accountName: "" },
    PRE_DISBURSEMENT_FEE: dbSettings.PRE_DISBURSEMENT_FEE !== undefined ? dbSettings.PRE_DISBURSEMENT_FEE : (config.PRE_DISBURSEMENT_FEE !== undefined ? config.PRE_DISBURSEMENT_FEE : ""),
    MAX_EXTENSIONS: dbSettings.MAX_EXTENSIONS !== undefined ? dbSettings.MAX_EXTENSIONS : (config.MAX_EXTENSIONS !== undefined ? config.MAX_EXTENSIONS : ""),
    UPGRADE_PERCENT: dbSettings.UPGRADE_PERCENT !== undefined ? dbSettings.UPGRADE_PERCENT : (config.UPGRADE_PERCENT !== undefined ? config.UPGRADE_PERCENT : ""),
    FINE_RATE: dbSettings.FINE_RATE !== undefined ? dbSettings.FINE_RATE : (config.FINE_RATE !== undefined ? config.FINE_RATE : ""),
    MAX_FINE_PERCENT: dbSettings.MAX_FINE_PERCENT !== undefined ? dbSettings.MAX_FINE_PERCENT : (config.MAX_FINE_PERCENT !== undefined ? config.MAX_FINE_PERCENT : "30"),
    MAX_LOAN_PER_CYCLE: dbSettings.MAX_LOAN_PER_CYCLE !== undefined ? dbSettings.MAX_LOAN_PER_CYCLE : (config.MAX_LOAN_PER_CYCLE !== undefined ? config.MAX_LOAN_PER_CYCLE : "10000000"),
    MIN_SYSTEM_BUDGET: dbSettings.MIN_SYSTEM_BUDGET !== undefined ? dbSettings.MIN_SYSTEM_BUDGET : (config.MIN_SYSTEM_BUDGET !== undefined ? config.MIN_SYSTEM_BUDGET : "1000000"),
    MAX_SINGLE_LOAN_AMOUNT: dbSettings.MAX_SINGLE_LOAN_AMOUNT !== undefined ? dbSettings.MAX_SINGLE_LOAN_AMOUNT : (config.MAX_SINGLE_LOAN_AMOUNT !== undefined ? config.MAX_SINGLE_LOAN_AMOUNT : "10000000"),
    PAYOS_CLIENT_ID: dbSettings.PAYOS_CLIENT_ID || config.PAYOS_CLIENT_ID || "",
    PAYOS_API_KEY: dbSettings.PAYOS_API_KEY || config.PAYOS_API_KEY || "",
    PAYOS_CHECKSUM_KEY: dbSettings.PAYOS_CHECKSUM_KEY || config.PAYOS_CHECKSUM_KEY || ""
  };
  
  res.json(merged);
});

router.post("/settings", async (req: any, res) => {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ error: "Chỉ Admin mới có quyền thay đổi cài đặt" });
  }

  const newConfig = req.body;
  const client = initSupabase();
  
  // 1. Save credentials to file (still needed for initial boot)
  const fileConfig: any = {};
  if (newConfig.SUPABASE_URL) fileConfig.SUPABASE_URL = newConfig.SUPABASE_URL;
  if (newConfig.SUPABASE_SERVICE_ROLE_KEY) fileConfig.SUPABASE_SERVICE_ROLE_KEY = newConfig.SUPABASE_SERVICE_ROLE_KEY;
  
  if (Object.keys(fileConfig).length > 0) {
    saveConfig(fileConfig);
    initSupabase(true); // Re-init if credentials changed
    payosInstance = null; // Force re-init if PayOS keys changed
  }
  
  // 2. Save system settings to Supabase for persistence
  const systemSettings: any = {};
  const systemKeys = [
    'PAYMENT_ACCOUNT', 'PRE_DISBURSEMENT_FEE', 'MAX_EXTENSIONS', 
    'UPGRADE_PERCENT', 'FINE_RATE', 'MAX_FINE_PERCENT', 
    'MAX_LOAN_PER_CYCLE', 'MIN_SYSTEM_BUDGET', 'MAX_SINGLE_LOAN_AMOUNT',
    'IMGBB_API_KEY', 'PAYOS_CLIENT_ID', 'PAYOS_API_KEY', 'PAYOS_CHECKSUM_KEY'
  ];
  
  systemKeys.forEach(key => {
    if (newConfig[key] !== undefined) {
      systemSettings[key] = newConfig[key];
      // Update global config object for immediate use
      config[key] = newConfig[key];
    }
  });
  
  // Reset PayOS if keys were updated in systemSettings
  if (newConfig.PAYOS_CLIENT_ID || newConfig.PAYOS_API_KEY || newConfig.PAYOS_CHECKSUM_KEY) {
    payosInstance = null;
  }
  
  const savedToDb = await saveSystemSettings(client, systemSettings);
  
  if (savedToDb) {
    res.json({ 
      success: true, 
      message: "Cài đặt đã được lưu vĩnh viễn vào Supabase.",
      settings: newConfig
    });
  } else {
    // Fallback to file if DB fails
    saveConfig(newConfig);
    res.json({ 
      success: true, 
      message: "Cài đặt đã được lưu vào tệp tin (Lưu ý: Có thể bị mất khi Vercel restart).",
      settings: newConfig
    });
  }
});

router.get("/check-bank-account", async (req, res) => {
  const { bin, accountNumber } = req.query;
  if (!bin || !accountNumber) {
    return res.status(400).json({ error: "Thiếu thông tin ngân hàng" });
  }

  try {
    // Using VietQR API for bank account lookup
    const response = await fetch("https://api.vietqr.io/v2/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bin, accountNumber })
    });

    const data = await response.json();
    if (data.code === "00" && data.data) {
      res.json({ success: true, accountName: data.data.accountName });
    } else {
      res.status(404).json({ error: "Không tìm thấy tài khoản ngân hàng" });
    }
  } catch (e) {
    console.error("[BANK LOOKUP ERROR]", e);
    res.status(500).json({ error: "Lỗi khi tra cứu tài khoản ngân hàng" });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { phone, password } = req.body;
    
    const client = initSupabase();
    
    // 1. Try to find user in Supabase first
    if (client) {
      const { data: users, error } = await client
        .from('users')
        .select('*')
        .eq('phone', phone)
        .limit(1);

      if (error) {
        console.error("[SUPABASE ERROR] Login query failed:", JSON.stringify(error));
      } else if (users && users.length > 0) {
        const user = users[0];
        
        // Check password
        if (user.password && typeof user.password === 'string') {
          try {
            const isMatch = await bcrypt.compare(password, user.password);
            if (isMatch) {
              // Remove password before sending
              const { password: _, ...userWithoutPassword } = user;
              const token = jwt.sign({ id: user.id, isAdmin: user.isAdmin }, JWT_SECRET, { expiresIn: '24h' });
              
              return res.json({
                success: true,
                user: userWithoutPassword,
                token
              });
            } else {
              return res.status(401).json({ error: "Mật khẩu không chính xác." });
            }
          } catch (bcryptError) {
            console.error("[BCRYPT ERROR] Failed to compare password:", bcryptError);
          }
        }
      }
    } else {
      console.warn("[LOGIN] Supabase client not initialized. Falling back to hardcoded admin check.");
    }
    
    // 2. Fallback to hardcoded Admin check if Supabase check fails or user not found
    // This ensures admin can always log in to fix configuration
    if (phone === ADMIN_PHONE && password === ADMIN_PASSWORD) {
      const adminUser = {
        id: 'AD01', phone: ADMIN_PHONE, fullName: 'QUẢN TRỊ VIÊN', idNumber: 'SYSTEM_ADMIN',
        balance: 500000000, totalLimit: 500000000, rank: 'diamond', rankProgress: 10,
        isLoggedIn: true, isAdmin: true
      };
      const token = jwt.sign({ id: adminUser.id, isAdmin: true }, JWT_SECRET, { expiresIn: '24h' });
      return res.json({
        success: true,
        user: adminUser,
        token
      });
    }

    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    return res.status(401).json({ error: "Số điện thoại hoặc mật khẩu không chính xác." });

  } catch (e: any) {
    console.error("Lỗi login:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/register", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    
    const userData = req.body;
    if (!userData || !userData.phone || !userData.password) {
      return res.status(400).json({ error: "Thiếu thông tin đăng ký" });
    }

    // Check if user already exists
    const { data: existingUser, error: checkError } = await client
      .from('users')
      .select('id')
      .eq('phone', userData.phone)
      .limit(1);
    
    if (checkError) throw checkError;
    if (existingUser && existingUser.length > 0) {
      return res.status(400).json({ error: "Số điện thoại này đã được đăng ký." });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(userData.password, salt);

    const newUser = {
      ...userData,
      password: hashedPassword,
      updatedAt: Date.now()
    };

    const sanitizedUser = sanitizeData([newUser], USER_WRITE_COLUMNS)[0];
    
    const { error: insertError } = await client.from('users').insert(sanitizedUser);
    if (insertError) throw insertError;

    const token = jwt.sign({ id: sanitizedUser.id, isAdmin: false }, JWT_SECRET, { expiresIn: '24h' });
    
    res.json({
      success: true,
      token
    });
  } catch (e: any) {
    console.error("Lỗi register:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

let lastPingTime = 0;
const PING_INTERVAL = 1 * 60 * 60 * 1000; // 1 hour

// Passive Keep-Alive Middleware
router.use(async (req, res, next) => {
  const now = Date.now();
  if (now - lastPingTime > PING_INTERVAL) {
    lastPingTime = now;
    // Don't await, let it run in background
    keepAliveSupabase().catch(e => console.error("[Passive-Keep-Alive] Error:", e));
  }
  next();
});

router.get("/data", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) {
      return res.status(500).json({
        error: "Cấu hình Supabase không hợp lệ",
        message: "Hệ thống chưa được cấu hình Supabase URL hoặc Service Role Key."
      });
    }

    const userId = req.query.userId as string;
    const isAdmin = req.query.isAdmin === 'true';

    // Individual query functions with role-based filtering and pagination
    const fetchUsers = async () => {
      try {
        const from = parseInt(req.query.userFrom as string) || 0;
        const to = parseInt(req.query.userTo as string) || (req.query.full === 'true' ? 999 : 19);

        // Security: Only fetch full columns if explicitly requested (e.g. for profile or admin edit)
        // AND ensure password is NEVER included in data fetch
        const columns = (req.query.full === 'true' ? USER_COLUMNS : USER_SUMMARY_COLUMNS)
          .filter(c => c !== 'password')
          .join(',');
          
        let query = client.from('users').select(columns);
        
        // SECURITY: If not admin, ONLY allow fetching own data
        if (!isAdmin) {
          if (!userId) return [];
          query = query.eq('id', userId);
        } else {
          // Pagination for admin
          query = query.order('id', { ascending: true }).range(from, to);
        }
        
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
      } catch (e: any) {
        console.error("Lỗi fetch users:", e.message || e);
        return [];
      }
    };

    const fetchLoans = async () => {
      try {
        const from = parseInt(req.query.loanFrom as string) || 0;
        const to = parseInt(req.query.loanTo as string) || (req.query.full === 'true' ? 999 : 19);

        const columns = req.query.full === 'true' ? LOAN_COLUMNS.join(',') : LOAN_SUMMARY_COLUMNS.join(',');
        let query = client.from('loans').select(columns);
        if (!isAdmin && userId) {
          query = query.eq('userId', userId);
        } else if (isAdmin) {
          // Pagination for admin
          query = query.order('id', { ascending: false }).range(from, to);
        }
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
      } catch (e: any) {
        console.error("Lỗi fetch loans:", e.message || e);
        return [];
      }
    };

    const fetchNotifications = async () => {
      try {
        const from = parseInt(req.query.notifFrom as string) || 0;
        const to = parseInt(req.query.notifTo as string) || 19;

        const columns = req.query.full === 'true' ? NOTIFICATION_COLUMNS.join(',') : NOTIFICATION_SUMMARY_COLUMNS.join(',');
        let query = client.from('notifications').select(columns).order('id', { ascending: false });
        if (!isAdmin && userId) {
          query = query.eq('userId', userId);
        }
        const { data, error } = await query.range(from, to);
        if (error) throw error;
        return data || [];
      } catch (e: any) {
        console.error("Lỗi fetch notifications:", e.message || e);
        return [];
      }
    };

    const fetchConfig = async () => {
      try {
        const { data, error } = await client.from('config').select('key, value');
        if (error) throw error;
        return data || [];
      } catch (e: any) {
        console.error("Lỗi fetch config:", e.message || e);
        return [];
      }
    };

    // Parallelize queries
    const start = Date.now();
    const [users, loans, notifications, config] = await Promise.all([
      fetchUsers(),
      fetchLoans(),
      fetchNotifications(),
      fetchConfig()
    ]);
    const end = Date.now();
    console.log(`[API] Data fetch took ${end - start}ms. Users: ${users.length}, Loans: ${loans.length}`);

    const budget = Number(config?.find(c => c.key === 'budget')?.value) || 30000000;
    const rankProfit = Number(config?.find(c => c.key === 'rankProfit')?.value) || 0;
    const loanProfit = Number(config?.find(c => c.key === 'loanProfit')?.value) || 0;
    const monthlyStats = config?.find(c => c.key === 'monthlyStats')?.value || [];
    const lastKeepAlive = config?.find(c => c.key === 'lastKeepAlive')?.value || null;

    const payload = {
      users,
      loans,
      notifications,
      budget,
      rankProfit,
      loanProfit,
      monthlyStats,
      lastKeepAlive
    };

    // Only calculate storage usage if explicitly requested
    let usage = 0;
    if (req.query.checkStorage === 'true') {
      usage = getStorageUsage(payload);
    }
    
    const isFull = usage > STORAGE_LIMIT_MB;

    // Run cleanup in background if usage is high
    if (usage > STORAGE_LIMIT_MB * 0.8) {
      autoCleanupStorage();
    }

    sendSafeJson(res, {
      ...payload,
      storageFull: isFull,
      storageUsage: usage.toFixed(2)
    });
  } catch (e: any) {
    console.error("Lỗi nghiêm trọng trong /api/data:", e);
    res.status(500).json({ 
      error: "Lỗi hệ thống", 
      message: `Đã xảy ra lỗi nghiêm trọng: ${e.message || "Không xác định"}. Vui lòng kiểm tra lại kết nối Supabase.` 
    });
  }
});

router.post("/users", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const incomingUsers = req.body;
    if (!Array.isArray(incomingUsers)) {
      return res.status(400).json({ error: "Dữ liệu phải là mảng" });
    }

    // Hash passwords for new users
    const processedUsers = await Promise.all(incomingUsers.map(async (u) => {
      if (u.password && typeof u.password === 'string' && !u.password.startsWith('$2a$')) { // Simple check if already hashed
        const salt = await bcrypt.genSalt(10);
        u.password = await bcrypt.hash(u.password, salt);
      }
      return u;
    }));

    const sanitizedUsers = sanitizeData(processedUsers, USER_COLUMNS);
    if (sanitizedUsers.length === 0) {
      return res.status(400).json({ error: "Không có dữ liệu hợp lệ để lưu" });
    }

    // Bulk upsert is much more efficient than a loop
    const { error } = await client.from('users').upsert(sanitizedUsers, { onConflict: 'id' });
    if (error) {
      console.error("Lỗi upsert users:", JSON.stringify(error));
      return res.status(500).json({ 
        error: "Lỗi cơ sở dữ liệu", 
        message: error.message, 
        code: error.code,
        hint: error.hint || "Hãy đảm bảo bạn đã chạy SQL schema trong Supabase SQL Editor."
      });
    }
    
    // Emit real-time update
    const io = req.app.get("io");
    if (io) {
      sanitizedUsers.forEach(u => {
        io.to(`user_${u.id}`).emit("user_updated", u);
      });
      io.to("admin").emit("users_updated", sanitizedUsers);
    }
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/users:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/loans", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const incomingLoans = req.body;
    if (!Array.isArray(incomingLoans)) {
      return res.status(400).json({ error: "Dữ liệu phải là mảng" });
    }

    // Anti-replay check for bankTransactionId
    for (const loan of incomingLoans) {
      if (loan.bankTransactionId) {
        const { data: existing, error: checkError } = await client
          .from('loans')
          .select('id')
          .eq('bankTransactionId', loan.bankTransactionId)
          .neq('id', loan.id)
          .limit(1);
        
        if (checkError) {
          console.error("Lỗi check bankTransactionId:", JSON.stringify(checkError));
        } else if (existing && existing.length > 0) {
          return res.status(400).json({ 
            error: "Giao dịch đã tồn tại", 
            message: `Mã giao dịch ${loan.bankTransactionId} đã được sử dụng cho một khoản vay khác. Vui lòng kiểm tra lại.` 
          });
        }
      }
    }

    const sanitizedLoans = sanitizeData(incomingLoans, LOAN_COLUMNS);
    if (sanitizedLoans.length === 0) {
      return res.status(400).json({ error: "Không có dữ liệu hợp lệ để lưu" });
    }

    // Bulk upsert
    const { error } = await client.from('loans').upsert(sanitizedLoans, { onConflict: 'id' });
    if (error) {
      console.error("Lỗi upsert loans:", JSON.stringify(error));
      return res.status(500).json({ 
        error: "Lỗi cơ sở dữ liệu", 
        message: error.message, 
        code: error.code,
        hint: error.hint || "Hãy đảm bảo bạn đã chạy SQL schema trong Supabase SQL Editor."
      });
    }
    
    // Emit real-time update
    const io = req.app.get("io");
    if (io) {
      sanitizedLoans.forEach(l => {
        io.to(`user_${l.userId}`).emit("loan_updated", l);
      });
      io.to("admin").emit("loans_updated", sanitizedLoans);
    }
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/loans:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/notifications", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const incomingNotifs = req.body;
    if (!Array.isArray(incomingNotifs)) {
      return res.status(400).json({ error: "Dữ liệu phải là mảng" });
    }

    const sanitizedNotifs = sanitizeData(incomingNotifs, NOTIFICATION_COLUMNS);
    if (sanitizedNotifs.length === 0) {
      return res.status(400).json({ error: "Không có dữ liệu hợp lệ để lưu" });
    }

    // Bulk upsert
    const { error } = await client.from('notifications').upsert(sanitizedNotifs, { onConflict: 'id' });
    if (error) {
      console.error("Lỗi upsert notifications:", JSON.stringify(error));
      return res.status(500).json({ 
        error: "Lỗi cơ sở dữ liệu", 
        message: error.message, 
        code: error.code,
        hint: error.hint || "Hãy đảm bảo bạn đã chạy SQL schema trong Supabase SQL Editor."
      });
    }
    
    // Emit real-time update
    const io = req.app.get("io");
    if (io) {
      sanitizedNotifs.forEach(n => {
        io.to(`user_${n.userId}`).emit("notification_updated", n);
      });
      io.to("admin").emit("notifications_updated", sanitizedNotifs);
    }
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/notifications:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/budget", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { budget } = req.body;
    const { error } = await client.from('config').upsert({ key: 'budget', value: budget }, { onConflict: 'key' });
    if (error) throw error;
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/budget:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/rankProfit", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { rankProfit } = req.body;
    const { error } = await client.from('config').upsert({ key: 'rankProfit', value: rankProfit }, { onConflict: 'key' });
    if (error) throw error;
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/rankProfit:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/loanProfit", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { loanProfit } = req.body;
    const { error } = await client.from('config').upsert({ key: 'loanProfit', value: loanProfit }, { onConflict: 'key' });
    if (error) throw error;
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/loanProfit:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/monthlyStats", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { monthlyStats } = req.body;
    const { error } = await client.from('config').upsert({ key: 'monthlyStats', value: monthlyStats }, { onConflict: 'key' });
    if (error) throw error;
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/monthlyStats:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.delete("/users/:id", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const userId = req.params.id;
    await Promise.all([
      client.from('users').delete().eq('id', userId),
      client.from('loans').delete().eq('userId', userId),
      client.from('notifications').delete().eq('userId', userId)
    ]);
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong DELETE /api/users/:id:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

// Helper to filter object keys based on allowed columns
const sanitizeData = (data: any[], allowedColumns: string[]) => {
  if (!Array.isArray(data)) return [];
  return data.map(item => {
    if (!item || typeof item !== 'object') return null;
    const sanitized: any = {};
    allowedColumns.forEach(col => {
      if (Object.prototype.hasOwnProperty.call(item, col)) {
        sanitized[col] = item[col];
      }
    });
    return sanitized;
  }).filter(item => item && item.id); // Ensure ID exists and item is not null
};

const USER_COLUMNS = [
  'id', 'phone', 'fullName', 'idNumber', 'balance', 'totalLimit', 'rank', 
  'rankProgress', 'isLoggedIn', 'isAdmin', 'pendingUpgradeRank', 
  'rankUpgradeBill', 'address', 'joinDate', 'idFront', 'idBack', 
  'refZalo', 'relationship', 'lastLoanSeq', 'bankName', 
  'bankAccountNumber', 'bankAccountHolder', 'hasJoinedZalo', 'updatedAt'
];

const USER_WRITE_COLUMNS = [...USER_COLUMNS, 'password'];

const USER_SUMMARY_COLUMNS = [
  'id', 'phone', 'fullName', 'idNumber', 'balance', 'totalLimit', 'rank', 
  'rankProgress', 'isLoggedIn', 'isAdmin', 'pendingUpgradeRank', 
  'address', 'joinDate', 'refZalo', 'relationship', 'lastLoanSeq', 'bankName', 
  'bankAccountNumber', 'bankAccountHolder', 'hasJoinedZalo', 'updatedAt'
];

const LOAN_COLUMNS = [
  'id', 'userId', 'userName', 'amount', 'date', 'createdAt', 'status', 
  'fine', 'billImage', 'bankTransactionId', 'signature', 'rejectionReason', 
  'settlementType', 'partialAmount', 'principalPaymentCount', 'extensionCount', 'updatedAt'
];

const LOAN_SUMMARY_COLUMNS = [
  'id', 'userId', 'userName', 'amount', 'date', 'createdAt', 'status', 
  'fine', 'bankTransactionId', 'rejectionReason', 
  'settlementType', 'partialAmount', 'principalPaymentCount', 'extensionCount', 'updatedAt'
];

const NOTIFICATION_COLUMNS = [
  'id', 'userId', 'title', 'message', 'time', 'read', 'type'
];

const NOTIFICATION_SUMMARY_COLUMNS = [
  'id', 'userId', 'title', 'time', 'read', 'type'
];

router.post("/sync", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { users, loans, notifications, budget, rankProfit, loanProfit, monthlyStats } = req.body;
    
    // Use a sequential approach for critical updates to prevent race conditions
    // and ensure data integrity under high load
    
    if (users && Array.isArray(users) && users.length > 0) {
      // Hash passwords for users in sync if they are not already hashed
      const processedUsers = await Promise.all(users.map(async (u) => {
        if (u.password && !u.password.startsWith('$2a$')) {
          const salt = await bcrypt.genSalt(10);
          u.password = await bcrypt.hash(u.password, salt);
        }
        return u;
      }));
      
      const sanitizedUsers = sanitizeData(processedUsers, USER_WRITE_COLUMNS);
      if (sanitizedUsers.length > 0) {
        const { error } = await client.from('users').upsert(sanitizedUsers, { onConflict: 'id' });
        if (error) {
          console.error("[SYNC] Users upsert failed:", JSON.stringify(error));
          throw error;
        }
      }
    }
    
    if (loans && Array.isArray(loans) && loans.length > 0) {
      const sanitizedLoans = sanitizeData(loans, LOAN_COLUMNS);
      if (sanitizedLoans.length > 0) {
        const { error } = await client.from('loans').upsert(sanitizedLoans, { onConflict: 'id' });
        if (error) {
          console.error("[SYNC] Loans upsert failed:", JSON.stringify(error));
          // If it's a missing column error, try again without the new columns
          if (error.code === '42703' || (error.message && (error.message.includes('column "principalPaymentCount" does not exist') || error.message.includes('column "partialAmount" does not exist')))) {
            console.warn("[SYNC] Retrying loans upsert without new columns...");
            const fallbackColumns = LOAN_COLUMNS.filter(c => c !== 'principalPaymentCount' && c !== 'partialAmount');
            const saferLoans = sanitizeData(loans, fallbackColumns);
            const { error: retryError } = await client.from('loans').upsert(saferLoans, { onConflict: 'id' });
            if (retryError) throw retryError;
          } else {
            throw error;
          }
        }
      }
    }
    
    if (notifications && Array.isArray(notifications) && notifications.length > 0) {
      const sanitizedNotifications = sanitizeData(notifications, NOTIFICATION_COLUMNS);
      if (sanitizedNotifications.length > 0) {
        const { error } = await client.from('notifications').upsert(sanitizedNotifications, { onConflict: 'id' });
        if (error) {
          console.error("[SYNC] Notifications upsert failed:", JSON.stringify(error));
          throw error;
        }
      }
    }
    
    const configUpdates = [];
    if (budget !== undefined) configUpdates.push({ key: 'budget', value: budget });
    if (rankProfit !== undefined) configUpdates.push({ key: 'rankProfit', value: rankProfit });
    if (loanProfit !== undefined) configUpdates.push({ key: 'loanProfit', value: loanProfit });
    if (monthlyStats !== undefined) configUpdates.push({ key: 'monthlyStats', value: monthlyStats });
    
    if (configUpdates.length > 0) {
      const { error } = await client.from('config').upsert(configUpdates, { onConflict: 'key' });
      if (error) throw error;
    }
    
    // Emit real-time update
    const io = req.app.get("io");
    if (io) {
      if (users) users.forEach((u: any) => io.to(`user_${u.id}`).emit("user_updated", u));
      if (loans) loans.forEach((l: any) => io.to(`user_${l.userId}`).emit("loan_updated", l));
      if (notifications) notifications.forEach((n: any) => io.to(`user_${n.userId}`).emit("notification_updated", n));
      
      // Always notify admin of sync
      io.to("admin").emit("sync_completed", { users, loans, notifications, configUpdates });
      
      // If config changed, notify everyone or just admin? Usually budget affects everyone
      if (configUpdates.length > 0) {
        io.emit("config_updated", configUpdates);
      }
    }
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/sync:", e);
    res.status(500).json({ 
      success: false,
      error: "Internal Server Error", 
      message: e.message || "Lỗi đồng bộ dữ liệu"
    });
  }
});

router.post("/reset", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    
    // Delete all data except admin
    await Promise.all([
      client.from('users').delete().neq('id', 'AD01'),
      client.from('loans').delete().neq('id', 'KEEP_NONE'),
      client.from('notifications').delete().neq('id', 'KEEP_NONE'),
      client.from('config').upsert({ key: 'budget', value: 30000000 }, { onConflict: 'key' }),
      client.from('config').upsert({ key: 'rankProfit', value: 0 }, { onConflict: 'key' }),
      client.from('config').upsert({ key: 'loanProfit', value: 0 }, { onConflict: 'key' }),
      client.from('config').upsert({ key: 'monthlyStats', value: [] }, { onConflict: 'key' })
    ]);
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/reset:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/migrate", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    
    console.log("[Migration] Attempting to add new columns...");
    
    const { error } = await client.from('loans').select('principalPaymentCount, partialAmount').limit(1);
    
    if (error && (error.code === '42703' || error.message.includes('column "principalPaymentCount" does not exist') || error.message.includes('column "partialAmount" does not exist'))) {
      return res.status(400).json({
        success: false,
        error: "Missing Column",
        message: "Cột 'principalPaymentCount' hoặc 'partialAmount' chưa tồn tại trong bảng 'loans'. Vui lòng truy cập Supabase SQL Editor và chạy lệnh: ALTER TABLE loans ADD COLUMN \"principalPaymentCount\" INTEGER DEFAULT 0; ALTER TABLE loans ADD COLUMN \"partialAmount\" INTEGER DEFAULT 0;"
      });
    }
    
    const { error: configError } = await client.from('config').select('key').limit(1);
    if (configError && configError.code === 'PGRST116') {
      // Table might exist but is empty, that's fine
    } else if (configError) {
      console.warn("[Migration] Config table check error:", configError);
    }

    res.json({ success: true, message: "Cấu trúc cơ sở dữ liệu đã chính xác." });
  } catch (e: any) {
    console.error("Lỗi trong /api/migrate:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

router.post("/import", async (req, res) => {
  try {
    const client = initSupabase();
    if (!client) return res.status(503).json({ error: "Supabase not configured" });
    const { users, loans, notifications, budget, rankProfit, loanProfit, monthlyStats } = req.body;
    
    // 1. Upsert users first to satisfy foreign key constraints in loans/notifications
    if (users && Array.isArray(users) && users.length > 0) {
      const sanitizedUsers = sanitizeData(users, USER_COLUMNS);
      if (sanitizedUsers.length > 0) {
        const { error: userError } = await client.from('users').upsert(sanitizedUsers, { onConflict: 'id' });
        if (userError) {
          console.error("Import users error:", JSON.stringify(userError));
          return res.status(500).json({ success: false, message: "Lỗi khi lưu danh sách người dùng", error: userError });
        }
      }
    }
    
    // 2. Upsert other data in parallel
    const tasks = [];
    
    if (loans && Array.isArray(loans) && loans.length > 0) {
      const sanitizedLoans = sanitizeData(loans, LOAN_COLUMNS);
      if (sanitizedLoans.length > 0) {
        tasks.push(client.from('loans').upsert(sanitizedLoans, { onConflict: 'id' }));
      }
    }
    
    if (notifications && Array.isArray(notifications) && notifications.length > 0) {
      const sanitizedNotifications = sanitizeData(notifications, NOTIFICATION_COLUMNS);
      if (sanitizedNotifications.length > 0) {
        tasks.push(client.from('notifications').upsert(sanitizedNotifications, { onConflict: 'id' }));
      }
    }
    
    if (budget !== undefined) {
      tasks.push(client.from('config').upsert({ key: 'budget', value: budget }, { onConflict: 'key' }));
    }
    
    if (rankProfit !== undefined) {
      tasks.push(client.from('config').upsert({ key: 'rankProfit', value: rankProfit }, { onConflict: 'key' }));
    }
 
    if (loanProfit !== undefined) {
      tasks.push(client.from('config').upsert({ key: 'loanProfit', value: loanProfit }, { onConflict: 'key' }));
    }
 
    if (monthlyStats !== undefined) {
      tasks.push(client.from('config').upsert({ key: 'monthlyStats', value: monthlyStats }, { onConflict: 'key' }));
    }
    
    if (tasks.length > 0) {
      const results = await Promise.all(tasks);
      const errors = results.filter(r => r.error).map(r => r.error);
      
      if (errors.length > 0) {
        console.error("Import secondary data errors:", JSON.stringify(errors));
        return res.status(500).json({ success: false, message: "Lỗi khi lưu dữ liệu phụ trợ", errors });
      }
    }
    
    sendSafeJson(res, { success: true });
  } catch (e: any) {
    console.error("Lỗi trong /api/import:", e);
    res.status(500).json({ error: "Internal Server Error", message: e.message });
  }
});

// Specific health check for Vercel deployment verification
router.get("/api-health", (req, res) => {
  const client = initSupabase();
  res.json({ 
    status: "ok", 
    environment: process.env.NODE_ENV || 'production', 
    supabase: !!client,
    timestamp: new Date().toISOString(),
    url: req.url,
    method: req.method
  });
});

// Export the router
export { router as apiRouter };
export default app;
