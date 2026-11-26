const express = require("express");
const cors = require("cors");
require("dotenv").config();
const { initDatabase } = require("./config/database");

const app = express();

// Middleware
const config = require("./config/config");
app.disable("x-powered-by");
// Request log: method, path, status, duration (no bodies, no tokens)
app.use((req, res, next) => {
  const t = Date.now();
  res.on("finish", () => { if (req.path.startsWith("/api")) console.log(`${new Date().toISOString()} ${req.method} ${req.path} ${res.statusCode} ${Date.now() - t}ms`); });
  next();
});
app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
  next();
});
// Only the configured frontend origin may call the API from a browser (same-origin always works)
const allowedOrigins = (process.env.CORS_ORIGINS || config.frontend.url).split(",").map((o) => o.trim());
app.use(cors({ origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)) }));
app.use(express.json({ limit: "8mb" })); // room for base64 photos

// ✅ ADD THIS LINE HERE
app.use(express.static("public", {
  extensions: ["html"],
  setHeaders: (res, filePath) => { if (/.(html|css|js)$/.test(filePath)) res.set("Cache-Control", "no-cache"); },
}));

// Import Routes
const authRoutes = require("./routes/auth");
const citizenRoutes = require("./routes/citizen");
const collectorRoutes = require("./routes/collector");
const adminRoutes = require("./routes/admin");
const partnerRoutes = require("./routes/partner");

// Use Routes
app.get("/api/health", (req, res) => res.json({ ok: true, uptime: process.uptime() }));
app.use("/api/auth", authRoutes);
app.use("/api/citizen", citizenRoutes);
app.use("/api/collector", collectorRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/partner", partnerRoutes);

// Unknown API paths and unhandled errors return JSON, never stack traces
app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Upload too large (max 8 MB)" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Something went wrong" });
});

// Test route
//app.get("/", (req, res) => {
  //res.send("🚀 Binly Backend Running Successfully");
//});

// PORT
const PORT = process.env.PORT || 3000;

initDatabase()
  .then(() => {
    app.listen(PORT, () => console.log(`✅ Server running on http://localhost:${PORT}`));
    // daily backup + voucher expiry sweep
    const backup = require("./scripts/backup");
    const vouchers = require("./services/vouchers");
    const daily = () => {
      backup().then((f) => console.log("Backup:", f)).catch((e) => console.error("Backup failed:", e.message));
      vouchers.expireOld().catch(() => {});
    };
    setTimeout(daily, 10000);
    setInterval(daily, 24 * 60 * 60 * 1000).unref();
  })
  .catch((err) => { console.error("DB init failed:", err); process.exit(1); });