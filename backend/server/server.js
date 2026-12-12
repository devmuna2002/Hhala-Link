const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
    throw new Error("JWT_SECRET must be set to a secret of at least 32 bytes");
}

const pool = require("./db");
const migrate = require("./scripts/migrate");
const authenticateToken = require("./middleware/auth");
const STORAGE_DIR = process.env.UPLOAD_DIR || path.join(__dirname, "uploads");
fs.mkdirSync(STORAGE_DIR, { recursive: true });

const authRoutes = require("./routes/auth");
const profileRoutes = require("./routes/profile");
const propertyRoutes = require("./routes/properties");
const applicationRoutes = require("./routes/applications");
const conversationRoutes = require("./routes/conversations");
const moverRoutes = require("./routes/movers");
const notificationRoutes = require("./routes/notifications");
const subscriptionRoutes = require("./routes/subscriptions");
const messageRoutes = require("./routes/messages");
const reviewRoutes = require("./routes/reviews");
const savedSearchRoutes = require("./routes/saved-searches");
const adminRoutes = require("./routes/admin");
const contactRoutes = require("./routes/contact");
const pushRoutes = require("./routes/push");
const rpcRoutes = require("./routes/rpc");

const app = express();

const allowedOrigins = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

if (process.env.NODE_ENV === "production" && allowedOrigins.length === 0) {
    throw new Error("CORS_ORIGINS must list allowed browser origins in production");
}

app.use(cors({
    origin(origin, callback) {
        const allowOrigin = !origin ||
            (process.env.NODE_ENV !== "production" && allowedOrigins.length === 0) ||
            allowedOrigins.includes(origin);
        callback(null, allowOrigin);
    }
}));
app.use(express.json({ limit: "1mb" }));


// ===============================
// API ROUTES
// ===============================

app.use("/api/auth", authRoutes);
app.use("/api/profiles", profileRoutes);
app.use("/api/properties", propertyRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/conversations", conversationRoutes);
app.use("/api/movers", moverRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/saved-searches", savedSearchRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/contact-submissions", contactRoutes.submissionRoutes);
app.use("/api/contact-alert", contactRoutes.alertRoutes);
app.use("/api/push-config", pushRoutes.configRoutes);
app.use("/api/push-send", pushRoutes.sendRoutes);
app.use("/api/rpc", rpcRoutes);

function storagePath(bucket, objectPath) {
    if (!/^[a-zA-Z0-9_-]+$/.test(bucket)) return null;
    const root = path.resolve(STORAGE_DIR);
    const target = path.resolve(root, bucket, ...objectPath.split("/"));
    return target.startsWith(root + path.sep) ? target : null;
}

function ownsStoragePath(req, objectPath) {
    return req.user.role === "admin" || objectPath.split("/")[0] === req.user.userId;
}

app.post(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/, authenticateToken, express.raw({ type: "*/*", limit: "50mb" }), (req, res) => {
    const bucket = req.params[0];
    const objectPath = req.params[1];
    const target = storagePath(bucket, objectPath);
    if (!target) return res.status(400).json({ message: "Invalid storage path" });
    if (!ownsStoragePath(req, objectPath)) return res.status(403).json({ message: "You can only upload to your own storage path" });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ message: "File body is empty" });
    try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // Umask-proof the tree: on locked-down hosts new folders can end up
        // without owner traverse/write bits (EACCES on every later upload).
        // chmod is unaffected by umask, mkdir's mode is not.
        fs.chmodSync(path.dirname(target), 0o755);
        fs.writeFileSync(target, req.body);
        res.status(201).json({ Key: `${bucket}/${objectPath}`, path: objectPath });
    } catch (error) {
        console.error("Storage upload error:", error);
        // Expose the errno (EACCES/ENOSPC/EROFS/…) so a failed write is
        // diagnosable from the client instead of an opaque 500.
        res.status(500).json({ message: "File upload failed", code: error?.code || "EIO" });
    }
});

app.get(/^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/, (req, res) => {
    const target = storagePath(req.params[0], req.params[1]);
    if (!target) return res.status(400).json({ message: "Invalid storage path" });
    if (!fs.existsSync(target)) return res.status(404).json({ message: "File not found" });
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.sendFile(target);
});

app.delete(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/, authenticateToken, (req, res) => {
    const objectPath = req.params[1];
    const target = storagePath(req.params[0], objectPath);
    if (!target) return res.status(400).json({ message: "Invalid storage path" });
    if (!ownsStoragePath(req, objectPath)) return res.status(403).json({ message: "You can only delete your own storage path" });
    if (!fs.existsSync(target)) return res.status(404).json({ message: "File not found" });
    fs.unlinkSync(target);
    res.status(204).end();
});

// ===============================
// HEALTH CHECK
// ===============================

app.get("/api/health", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW() AS now");

        res.json({
            success: true,
            message: "Hlala Link backend is running",
            databaseTime: result.rows[0].now
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Database connection failed"
        });
    }
});


// ===============================
// START SERVER
// ===============================

const PORT = process.env.PORT || 3000;

async function ensureVerificationAnswersColumn() {
    // Agent screening answers (admin-reviewed verification questions).
    // information_schema check keeps this safe on MySQL and MariaDB alike;
    // failures never block boot (the column is only written when present).
    try {
        const check = await pool.query(
            `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'profiles'
             AND COLUMN_NAME = 'verification_answers'`
        );
        if (Number(check.rows[0]?.c || 0) === 0) {
            await pool.query("ALTER TABLE profiles ADD COLUMN verification_answers JSON NULL");
            console.log("[boot] Added profiles.verification_answers column");
        }
    } catch (error) {
        console.warn("[boot] verification_answers column check skipped:", error?.message || error);
    }
}

async function startServer() {
    try {
        console.log(`[boot] NODE_ENV=${process.env.NODE_ENV || "(unset)"} PORT=${PORT}`);
        console.log(`[boot] MYSQL_URL=${process.env.MYSQL_URL ? "set" : "MISSING"} MYSQL_DATABASE=${process.env.MYSQL_DATABASE || "(unset)"} JWT_SECRET=${process.env.JWT_SECRET ? `set (${Buffer.byteLength(process.env.JWT_SECRET)} bytes)` : "MISSING"} CORS_ORIGINS=${process.env.CORS_ORIGINS || "(unset)"}`);
        await migrate();
        await ensureVerificationAnswersColumn();
        app.listen(PORT, () => {
            console.log(`Hlala Link API running on http://localhost:${PORT}`);
        });
    } catch (error) {
        // Log the FULL error: some driver failures carry an empty `.message`.
        console.error("API startup failed:", error);
        if (error && typeof error === "object") {
            console.error(`[boot] code=${error.code || "?"} message=${error.message || "(empty)"}`);
            if (error.stack) console.error(error.stack.split("\n").slice(0, 5).join("\n"));
        }
        await pool.end();
        process.exitCode = 1;
    }
}

startServer();

app.use((req, res) => {
    res.status(404).json({ success: false, message: "API route not found" });
});

app.use((error, req, res, next) => {
    if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
        return res.status(400).json({ success: false, message: "Invalid JSON body" });
    }
    console.error("Unhandled API error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
});