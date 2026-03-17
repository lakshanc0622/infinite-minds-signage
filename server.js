const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const cors = require("cors");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// ============================================
// DATA STORAGE (JSON file-based)
// ============================================

const DATA_DIR = path.join(__dirname, "data");
const STORAGE_DIR = path.join(__dirname, "storage");
const TV_FILE = path.join(DATA_DIR, "tvs.json");
const PLAYLIST_FILE = path.join(DATA_DIR, "playlists.json");
const MEDIA_FILE = path.join(DATA_DIR, "media.json");
const SCHEDULE_FILE = path.join(DATA_DIR, "schedules.json");

// Create directories
[DATA_DIR, STORAGE_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});
["images", "videos", "slides", "html"].forEach((folder) => {
    const dir = path.join(STORAGE_DIR, folder);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Helper functions
function readJSON(file, fallback = []) {
    try {
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {}
    return fallback;
}
function writeJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
function genId() {
    return crypto.randomBytes(8).toString("hex");
}

// ============================================
// FILE UPLOAD
// ============================================

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        let folder = "slides";
        if ([".mp4", ".avi", ".mkv", ".webm", ".mov"].includes(ext)) folder = "videos";
        else if ([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"].includes(ext)) folder = "images";
        else if ([".html", ".htm"].includes(ext)) folder = "html";
        cb(null, path.join(STORAGE_DIR, folder));
    },
    filename: (req, file, cb) => {
        const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
        cb(null, Date.now() + "_" + safeName);
    },
});

const upload = multer({ storage, limits: { fileSize: 500 * 1024 * 1024 } });

// ============================================
// STATIC FILES
// ============================================

app.use("/media", express.static(STORAGE_DIR));
app.use(express.static(path.join(__dirname, "public")));

// ============================================
// TV MANAGEMENT API
// ============================================

// Register a new TV (called from TV app on first launch)
app.post("/api/tv/register", (req, res) => {
    const { deviceId, deviceName } = req.body;
    const tvs = readJSON(TV_FILE);

    let tv = tvs.find((t) => t.deviceId === deviceId);
    if (tv) {
        tv.lastSeen = new Date().toISOString();
        tv.online = true;
        writeJSON(TV_FILE, tvs);
        return res.json(tv);
    }

    tv = {
        id: genId(),
        deviceId: deviceId || genId(),
        name: deviceName || "Unnamed TV",
        playlistId: null,
        online: true,
        lastSeen: new Date().toISOString(),
        createdAt: new Date().toISOString(),
    };
    tvs.push(tv);
    writeJSON(TV_FILE, tvs);
    res.json(tv);
});

// Get all TVs
app.get("/api/tvs", (req, res) => {
    const tvs = readJSON(TV_FILE);
    // Mark offline if not seen in 60 seconds
    const now = Date.now();
    tvs.forEach((tv) => {
        if (now - new Date(tv.lastSeen).getTime() > 60000) {
            tv.online = false;
        }
    });
    writeJSON(TV_FILE, tvs);
    res.json(tvs);
});

// Update TV (name, playlist assignment)
app.put("/api/tv/:id", (req, res) => {
    const tvs = readJSON(TV_FILE);
    const tv = tvs.find((t) => t.id === req.params.id);
    if (!tv) return res.status(404).json({ error: "TV not found" });

    if (req.body.name) tv.name = req.body.name;
    if (req.body.playlistId !== undefined) tv.playlistId = req.body.playlistId;

    writeJSON(TV_FILE, tvs);
    res.json(tv);
});

// Delete TV
app.delete("/api/tv/:id", (req, res) => {
    let tvs = readJSON(TV_FILE);
    tvs = tvs.filter((t) => t.id !== req.params.id);
    writeJSON(TV_FILE, tvs);
    res.json({ success: true });
});

// TV heartbeat (TV app calls this every 30s)
app.post("/api/tv/heartbeat", (req, res) => {
    const { deviceId } = req.body;
    const tvs = readJSON(TV_FILE);
    const tv = tvs.find((t) => t.deviceId === deviceId);
    if (tv) {
        tv.online = true;
        tv.lastSeen = new Date().toISOString();
        writeJSON(TV_FILE, tvs);
    }
    res.json({ ok: true });
});

// Get playlist for specific TV (TV app calls this)
app.get("/api/tv/:deviceId/playlist", (req, res) => {
    const tvs = readJSON(TV_FILE);
    const tv = tvs.find((t) => t.deviceId === req.params.deviceId);

    if (!tv || !tv.playlistId) {
        return res.json({ items: [], slideDuration: 10 });
    }

    const playlists = readJSON(PLAYLIST_FILE);
    const playlist = playlists.find((p) => p.id === tv.playlistId);

    if (!playlist) {
        return res.json({ items: [], slideDuration: 10 });
    }

    // Check schedule
    const schedules = readJSON(SCHEDULE_FILE);
    const tvSchedules = schedules.filter((s) => s.tvId === tv.id);
    const now = new Date();
    const currentTime = now.getHours() * 60 + now.getMinutes();
    const currentDay = now.getDay(); // 0=Sun, 1=Mon...

    for (const schedule of tvSchedules) {
        if (schedule.enabled) {
            const [startH, startM] = schedule.startTime.split(":").map(Number);
            const [endH, endM] = schedule.endTime.split(":").map(Number);
            const startMin = startH * 60 + startM;
            const endMin = endH * 60 + endM;

            if (
                schedule.days.includes(currentDay) &&
                currentTime >= startMin &&
                currentTime <= endMin
            ) {
                const scheduledPlaylist = playlists.find((p) => p.id === schedule.playlistId);
                if (scheduledPlaylist) {
                    return res.json({
                        items: scheduledPlaylist.items,
                        slideDuration: scheduledPlaylist.slideDuration || 10,
                    });
                }
            }
        }
    }

    res.json({
        items: playlist.items,
        slideDuration: playlist.slideDuration || 10,
    });
});

// ============================================
// PLAYLIST API
// ============================================

// Get all playlists
app.get("/api/playlists", (req, res) => {
    const playlists = readJSON(PLAYLIST_FILE);
    res.json(playlists);
});

// Create playlist
app.post("/api/playlist", (req, res) => {
    const { name } = req.body;
    const playlists = readJSON(PLAYLIST_FILE);
    const playlist = {
        id: genId(),
        name: name || "New Playlist",
        items: [],
        slideDuration: 10,
        createdAt: new Date().toISOString(),
    };
    playlists.push(playlist);
    writeJSON(PLAYLIST_FILE, playlists);
    res.json(playlist);
});

// Update playlist
app.put("/api/playlist/:id", (req, res) => {
    const playlists = readJSON(PLAYLIST_FILE);
    const playlist = playlists.find((p) => p.id === req.params.id);
    if (!playlist) return res.status(404).json({ error: "Playlist not found" });

    if (req.body.name) playlist.name = req.body.name;
    if (req.body.items) playlist.items = req.body.items;
    if (req.body.slideDuration) playlist.slideDuration = req.body.slideDuration;

    writeJSON(PLAYLIST_FILE, playlists);
    res.json(playlist);
});

// Delete playlist
app.delete("/api/playlist/:id", (req, res) => {
    let playlists = readJSON(PLAYLIST_FILE);
    playlists = playlists.filter((p) => p.id !== req.params.id);
    writeJSON(PLAYLIST_FILE, playlists);

    // Remove from TVs
    const tvs = readJSON(TV_FILE);
    tvs.forEach((tv) => {
        if (tv.playlistId === req.params.id) tv.playlistId = null;
    });
    writeJSON(TV_FILE, tvs);

    res.json({ success: true });
});

// ============================================
// MEDIA API
// ============================================

// Upload media
app.post("/api/upload", upload.array("files", 20), (req, res) => {
    if (!req.files || req.files.length === 0) {
        return res.status(400).json({ error: "No files uploaded" });
    }

    const mediaList = readJSON(MEDIA_FILE);
    const uploaded = [];

    req.files.forEach((file) => {
        const ext = path.extname(file.originalname).toLowerCase();
        let folder = "slides";
        let type = "image";
        if ([".mp4", ".avi", ".mkv", ".webm", ".mov"].includes(ext)) {
            folder = "videos";
            type = "video";
        } else if ([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"].includes(ext)) {
            folder = "images";
            type = "image";
        } else if ([".html", ".htm"].includes(ext)) {
            folder = "html";
            type = "html";
        }

        const media = {
            id: genId(),
            name: file.originalname,
            filename: file.filename,
            path: folder + "/" + file.filename,
            type: type,
            size: file.size,
            uploadedAt: new Date().toISOString(),
        };
        mediaList.push(media);
        uploaded.push(media);
    });

    writeJSON(MEDIA_FILE, mediaList);
    res.json({ success: true, files: uploaded });
});

// Get all media
app.get("/api/media", (req, res) => {
    const mediaList = readJSON(MEDIA_FILE);
    res.json(mediaList);
});

// Delete media
app.delete("/api/media/:id", (req, res) => {
    let mediaList = readJSON(MEDIA_FILE);
    const media = mediaList.find((m) => m.id === req.params.id);

    if (!media) return res.status(404).json({ error: "Media not found" });

    // Delete file
    const filePath = path.join(STORAGE_DIR, media.path);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    // Remove from media list
    mediaList = mediaList.filter((m) => m.id !== req.params.id);
    writeJSON(MEDIA_FILE, mediaList);

    // Remove from all playlists
    const playlists = readJSON(PLAYLIST_FILE);
    playlists.forEach((p) => {
        p.items = p.items.filter((item) => item.mediaId !== req.params.id);
    });
    writeJSON(PLAYLIST_FILE, playlists);

    res.json({ success: true });
});

// ============================================
// SCHEDULE API
// ============================================

app.get("/api/schedules", (req, res) => {
    res.json(readJSON(SCHEDULE_FILE));
});

app.post("/api/schedule", (req, res) => {
    const schedules = readJSON(SCHEDULE_FILE);
    const schedule = {
        id: genId(),
        tvId: req.body.tvId,
        playlistId: req.body.playlistId,
        startTime: req.body.startTime || "08:00",
        endTime: req.body.endTime || "18:00",
        days: req.body.days || [1, 2, 3, 4, 5], // Mon-Fri
        enabled: true,
        createdAt: new Date().toISOString(),
    };
    schedules.push(schedule);
    writeJSON(SCHEDULE_FILE, schedules);
    res.json(schedule);
});

app.put("/api/schedule/:id", (req, res) => {
    const schedules = readJSON(SCHEDULE_FILE);
    const schedule = schedules.find((s) => s.id === req.params.id);
    if (!schedule) return res.status(404).json({ error: "Schedule not found" });

    Object.assign(schedule, req.body);
    writeJSON(SCHEDULE_FILE, schedules);
    res.json(schedule);
});

app.delete("/api/schedule/:id", (req, res) => {
    let schedules = readJSON(SCHEDULE_FILE);
    schedules = schedules.filter((s) => s.id !== req.params.id);
    writeJSON(SCHEDULE_FILE, schedules);
    res.json({ success: true });
});

// ============================================
// START
// ============================================

app.listen(PORT, "0.0.0.0", () => {
    console.log(`\n========================================`);
    console.log(`  Infinite Minds Display Server v2.0`);
    console.log(`========================================`);
    console.log(`  Dashboard: http://localhost:${PORT}`);
    console.log(`  API:       http://localhost:${PORT}/api`);
    console.log(`========================================\n`);
});
