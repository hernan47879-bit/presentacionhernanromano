const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "systemprompt2026";
const HAS_POSTGRES = Boolean(process.env.DATABASE_URL);

const VALID_STATES = new Set(["nuevo", "contactado", "cerrado"]);

// ============================================================================
// CAPA DE BASE DE DATOS (PostgreSQL en Railway / JSON local para pruebas)
// ============================================================================
let pool = null;
const LOCAL_DATA_DIR = path.join(__dirname, "data");
const LOCAL_DATA_FILE = path.join(LOCAL_DATA_DIR, "contacts.json");
const LOCAL_COMMENTS_FILE = path.join(LOCAL_DATA_DIR, "comments.json");

if (HAS_POSTGRES) {
  const useSsl = process.env.PGSSL !== "false";
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: useSsl ? { rejectUnauthorized: false } : false
  });
}

async function initDb() {
  if (HAS_POSTGRES) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS contacts (
        id SERIAL PRIMARY KEY,
        nombre TEXT NOT NULL,
        telefono TEXT NOT NULL,
        email TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'nuevo',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS comments (
        id SERIAL PRIMARY KEY,
        nombre TEXT NOT NULL,
        rubro TEXT NOT NULL DEFAULT '',
        comentario TEXT NOT NULL,
        calificacion INTEGER NOT NULL DEFAULT 5,
        aprobado BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    console.log("[DB] Conectado a PostgreSQL y tablas 'contacts' y 'comments' listas.");
    return;
  }

  if (!fs.existsSync(LOCAL_DATA_DIR)) {
    fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(LOCAL_DATA_FILE)) {
    fs.writeFileSync(LOCAL_DATA_FILE, "[]", "utf8");
  }
  if (!fs.existsSync(LOCAL_COMMENTS_FILE)) {
    fs.writeFileSync(LOCAL_COMMENTS_FILE, "[]", "utf8");
  }
  console.log("[DB] Sin DATABASE_URL: usando almacenamiento local en data/*.json.");
}

function readLocalContacts() {
  try {
    const raw = fs.readFileSync(LOCAL_DATA_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function writeLocalContacts(items) {
  fs.writeFileSync(LOCAL_DATA_FILE, JSON.stringify(items, null, 2), "utf8");
}

async function insertContact({ nombre, telefono, email }) {
  if (HAS_POSTGRES) {
    const result = await pool.query(
      `INSERT INTO contacts (nombre, telefono, email)
       VALUES ($1, $2, $3)
       RETURNING id, nombre, telefono, email, estado, created_at`,
      [nombre, telefono, email]
    );
    return result.rows[0];
  }

  const items = readLocalContacts();
  const nextId = items.length ? Math.max(...items.map((c) => c.id)) + 1 : 1;
  const record = {
    id: nextId,
    nombre,
    telefono,
    email,
    estado: "nuevo",
    created_at: new Date().toISOString()
  };
  items.unshift(record);
  writeLocalContacts(items);
  return record;
}

async function listContacts() {
  if (HAS_POSTGRES) {
    const result = await pool.query(
      `SELECT id, nombre, telefono, email, estado, created_at
       FROM contacts
       ORDER BY created_at DESC`
    );
    return result.rows;
  }

  return readLocalContacts().sort(
    (a, b) => new Date(b.created_at) - new Date(a.created_at)
  );
}

async function updateContactStatus(id, estado) {
  if (HAS_POSTGRES) {
    const result = await pool.query(
      `UPDATE contacts SET estado = $1 WHERE id = $2
       RETURNING id, nombre, telefono, email, estado, created_at`,
      [estado, id]
    );
    return result.rows[0] || null;
  }

  const items = readLocalContacts();
  const idx = items.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  items[idx].estado = estado;
  writeLocalContacts(items);
  return items[idx];
}

async function deleteContact(id) {
  if (HAS_POSTGRES) {
    const result = await pool.query("DELETE FROM contacts WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
  }

  const items = readLocalContacts();
  const filtered = items.filter((c) => c.id !== id);
  if (filtered.length === items.length) return false;
  writeLocalContacts(filtered);
  return true;
}

// ============================================================================
// CAPA DE COMENTARIOS
// ============================================================================
function readLocalComments() {
  try {
    return JSON.parse(fs.readFileSync(LOCAL_COMMENTS_FILE, "utf8"));
  } catch {
    return [];
  }
}

function writeLocalComments(items) {
  fs.writeFileSync(LOCAL_COMMENTS_FILE, JSON.stringify(items, null, 2), "utf8");
}

async function insertComment({ nombre, rubro, comentario, calificacion }) {
  if (HAS_POSTGRES) {
    const result = await pool.query(
      `INSERT INTO comments (nombre, rubro, comentario, calificacion)
       VALUES ($1, $2, $3, $4)
       RETURNING id, nombre, rubro, comentario, calificacion, aprobado, created_at`,
      [nombre, rubro, comentario, calificacion]
    );
    return result.rows[0];
  }

  const items = readLocalComments();
  const nextId = items.length ? Math.max(...items.map((c) => c.id)) + 1 : 1;
  const record = {
    id: nextId,
    nombre,
    rubro,
    comentario,
    calificacion,
    aprobado: true,
    created_at: new Date().toISOString()
  };
  items.unshift(record);
  writeLocalComments(items);
  return record;
}

async function listComments(onlyApproved) {
  if (HAS_POSTGRES) {
    const sql = onlyApproved
      ? `SELECT id, nombre, rubro, comentario, calificacion, aprobado, created_at
         FROM comments WHERE aprobado = TRUE ORDER BY created_at DESC`
      : `SELECT id, nombre, rubro, comentario, calificacion, aprobado, created_at
         FROM comments ORDER BY created_at DESC`;
    const result = await pool.query(sql);
    return result.rows;
  }

  const items = readLocalComments().sort(
    (a, b) => new Date(b.created_at) - new Date(a.created_at)
  );
  return onlyApproved ? items.filter((c) => c.aprobado !== false) : items;
}

async function setCommentApproval(id, aprobado) {
  if (HAS_POSTGRES) {
    const result = await pool.query(
      `UPDATE comments SET aprobado = $1 WHERE id = $2
       RETURNING id, nombre, rubro, comentario, calificacion, aprobado, created_at`,
      [aprobado, id]
    );
    return result.rows[0] || null;
  }

  const items = readLocalComments();
  const idx = items.findIndex((c) => c.id === id);
  if (idx === -1) return null;
  items[idx].aprobado = aprobado;
  writeLocalComments(items);
  return items[idx];
}

async function deleteComment(id) {
  if (HAS_POSTGRES) {
    const result = await pool.query("DELETE FROM comments WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
  }

  const items = readLocalComments();
  const filtered = items.filter((c) => c.id !== id);
  if (filtered.length === items.length) return false;
  writeLocalComments(filtered);
  return true;
}

// ============================================================================
// MIDDLEWARE Y SEGURIDAD
// ============================================================================
app.use(express.json({ limit: "64kb" }));

function verifyPassword(provided) {
  if (typeof provided !== "string" || !provided) return false;
  const hashA = crypto.createHash("sha256").update(provided).digest();
  const hashB = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function requireAdmin(req, res, next) {
  const token = req.get("x-admin-password") || "";
  if (!verifyPassword(token)) {
    return res.status(401).json({ ok: false, error: "Contraseña incorrecta." });
  }
  return next();
}

// Archivos públicos permitidos (evita exponer server.js, package.json o data/)
app.use("/assets", express.static(path.join(__dirname, "assets")));

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

// ============================================================================
// ENDPOINTS API
// ============================================================================
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, storage: HAS_POSTGRES ? "postgres" : "local-json" });
});

app.post("/api/contact", async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || "").trim().slice(0, 120);
    const telefono = String(req.body?.telefono || "").trim().slice(0, 60);
    const email = String(req.body?.email || "").trim().slice(0, 160);

    if (!nombre || !telefono || !email) {
      return res.status(400).json({
        ok: false,
        error: "Completá nombre y apellido, teléfono y correo electrónico."
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        ok: false,
        error: "Ingresá un correo electrónico válido."
      });
    }

    const saved = await insertContact({ nombre, telefono, email });
    return res.status(201).json({ ok: true, id: saved.id });
  } catch (err) {
    console.error("[POST /api/contact]", err);
    return res.status(500).json({
      ok: false,
      error: "No se pudo guardar el contacto en la base de datos."
    });
  }
});

app.get("/api/contacts", requireAdmin, async (_req, res) => {
  try {
    const contacts = await listContacts();
    return res.json({ ok: true, contacts });
  } catch (err) {
    console.error("[GET /api/contacts]", err);
    return res.status(500).json({ ok: false, error: "Error al leer los contactos." });
  }
});

app.patch("/api/contacts/:id", requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const estado = String(req.body?.estado || "").trim().toLowerCase();

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "ID inválido." });
    }
    if (!VALID_STATES.has(estado)) {
      return res.status(400).json({ ok: false, error: "Estado inválido." });
    }

    const updated = await updateContactStatus(id, estado);
    if (!updated) {
      return res.status(404).json({ ok: false, error: "Contacto no encontrado." });
    }
    return res.json({ ok: true, contact: updated });
  } catch (err) {
    console.error("[PATCH /api/contacts/:id]", err);
    return res.status(500).json({ ok: false, error: "Error al actualizar el estado." });
  }
});

app.delete("/api/contacts/:id", requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "ID inválido." });
    }

    const deleted = await deleteContact(id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: "Contacto no encontrado." });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("[DELETE /api/contacts/:id]", err);
    return res.status(500).json({ ok: false, error: "Error al eliminar el contacto." });
  }
});

// Comentarios públicos (clientes que solicitaron un sistema)
app.get("/api/comments", async (_req, res) => {
  try {
    const comments = await listComments(true);
    return res.json({ ok: true, comments });
  } catch (err) {
    console.error("[GET /api/comments]", err);
    return res.status(500).json({ ok: false, error: "Error al cargar los comentarios." });
  }
});

app.post("/api/comments", async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || "").trim().slice(0, 100);
    const rubro = String(req.body?.rubro || "").trim().slice(0, 100);
    const comentario = String(req.body?.comentario || "").trim().slice(0, 600);
    const rawRating = Number(req.body?.calificacion);
    const calificacion = Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : 5;

    if (!nombre || !comentario) {
      return res.status(400).json({
        ok: false,
        error: "Completá tu nombre y tu comentario."
      });
    }

    const saved = await insertComment({ nombre, rubro, comentario, calificacion });
    return res.status(201).json({ ok: true, comment: saved });
  } catch (err) {
    console.error("[POST /api/comments]", err);
    return res.status(500).json({ ok: false, error: "No se pudo publicar el comentario." });
  }
});

app.get("/api/admin/comments", requireAdmin, async (_req, res) => {
  try {
    const comments = await listComments(false);
    return res.json({ ok: true, comments });
  } catch (err) {
    console.error("[GET /api/admin/comments]", err);
    return res.status(500).json({ ok: false, error: "Error al leer los comentarios." });
  }
});

app.patch("/api/admin/comments/:id", requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const aprobado = Boolean(req.body?.aprobado);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "ID inválido." });
    }
    const updated = await setCommentApproval(id, aprobado);
    if (!updated) {
      return res.status(404).json({ ok: false, error: "Comentario no encontrado." });
    }
    return res.json({ ok: true, comment: updated });
  } catch (err) {
    console.error("[PATCH /api/admin/comments/:id]", err);
    return res.status(500).json({ ok: false, error: "Error al actualizar el comentario." });
  }
});

app.delete("/api/admin/comments/:id", requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, error: "ID inválido." });
    }
    const deleted = await deleteComment(id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: "Comentario no encontrado." });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("[DELETE /api/admin/comments/:id]", err);
    return res.status(500).json({ ok: false, error: "Error al eliminar el comentario." });
  }
});

// ============================================================================
// ARRANQUE
// ============================================================================
initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`[Server] Escuchando en http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("[DB] Error al inicializar la base de datos:", err);
    process.exit(1);
  });
