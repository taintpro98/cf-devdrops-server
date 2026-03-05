import { Hono } from "hono";
import { cors } from "hono/cors";
import { swaggerUI } from "@hono/swagger-ui";

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const DEFAULT_EXPIRES_IN = 86400; // 24 hours
const STATS_CACHE_TTL = 60; // seconds

type Bindings = {
  DB: D1Database;
  BUCKET: R2Bucket;
  CACHE: KVNamespace;
  DOWNLOAD_EVENTS_QUEUE: Queue<DownloadEvent>;
  ADMIN_SECRET: string;
};

type DownloadEvent = {
  dropId: string;
  type: "download";
};

function generateId(): string {
  return crypto.randomUUID();
}

function generateToken(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36)).join("").slice(0, 12);
}

const app = new Hono<{ Bindings: Bindings }>();

app.use("*", cors());

const openApiDoc = {
  openapi: "3.0.0",
  info: {
    title: "DevDrop API",
    version: "1.0.0",
    description:
      "Minimal file sharing service - upload files and get share links that expire.",
  },
  paths: {
    "/": {
      get: {
        summary: "Health check",
        responses: { "200": { description: "Service status" } },
      },
    },
    "/drops": {
      post: {
        summary: "Create a drop",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  filename: { type: "string", default: "file" },
                  contentType: {
                    type: "string",
                    default: "application/octet-stream",
                  },
                  expiresInSeconds: { type: "integer", default: 86400 },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Returns upload URL and share URL" },
          "500": { description: "Server error" },
        },
      },
    },
    "/upload/{id}": {
      put: {
        summary: "Upload file to R2 (raw binary)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        responses: {
          "200": { description: "Upload successful" },
          "400": { description: "No file content" },
          "404": { description: "Drop not found" },
          "413": { description: "File too large (max 10MB)" },
        },
      },
      post: {
        summary: "Upload file to R2 (multipart/form-data, use in Swagger UI)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: {
                  file: { type: "string", format: "binary" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Upload successful" },
          "400": { description: "No file in form" },
          "404": { description: "Drop not found" },
          "413": { description: "File too large (max 10MB)" },
        },
      },
    },
    "/d/{token}": {
      get: {
        summary: "Download file (public)",
        parameters: [
          {
            name: "token",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": { description: "File stream" },
          "404": { description: "Not found" },
          "410": { description: "Expired or deleted" },
        },
      },
    },
    "/drops/{id}": {
      delete: {
        summary: "Soft delete (admin only)",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "Authorization",
            in: "header",
            required: true,
            schema: {
              type: "string",
              example: "Bearer <ADMIN_SECRET>",
            },
          },
        ],
        responses: {
          "200": { description: "Deleted" },
          "401": { description: "Unauthorized" },
          "404": { description: "Not found" },
        },
      },
    },
    "/stats/top": {
      get: {
        summary: "Top 10 downloaded files",
        responses: { "200": { description: "Cached 60 seconds" } },
      },
    },
  },
};

// OpenAPI JSON spec
app.get("/openapi.json", (c) => c.json(openApiDoc));

// Swagger UI
app.get("/docs", swaggerUI({ url: "/openapi.json" }));

// POST /drops - Create drop record, return upload URL + share URL
app.post("/drops", async (c) => {
  try {
    const body = await c.req.json<{
      filename?: string;
      contentType?: string;
      expiresInSeconds?: number;
    }>();

    const filename = body.filename ?? "file";
    const contentType = body.contentType ?? "application/octet-stream";
    const expiresInSeconds = body.expiresInSeconds ?? DEFAULT_EXPIRES_IN;

    const id = generateId();
    const token = generateToken();
    const r2Key = `drops/${id}`;
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + expiresInSeconds;

    const stmt = c.env.DB.prepare(
      `INSERT INTO drops (id, token, r2_key, filename, content_type, size, download_count, expires_at, created_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, NULL)`
    ).bind(id, token, r2Key, filename, contentType, expiresAt, now);

    await stmt.run();

    const baseUrl = new URL(c.req.url).origin;
    const uploadUrl = `${baseUrl}/upload/${id}`;
    const shareUrl = `${baseUrl}/d/${token}`;

    return c.json({
      id,
      token,
      uploadUrl,
      shareUrl,
      expiresAt,
    });
  } catch (e) {
    console.error("POST /drops error:", e);
    return c.json({ error: "Failed to create drop" }, 500);
  }
});

// PUT /upload/:id - Upload file to R2
app.put("/upload/:id", async (c) => {
  const id = c.req.param("id");
  const body = c.req.raw.body;
  const contentLength = c.req.header("content-length");

  if (!body) {
    return c.json({ error: "No file content" }, 400);
  }

  const size = contentLength ? parseInt(contentLength, 10) : NaN;
  if (!Number.isFinite(size) || size < 0) {
    return c.json({ error: "Content-Length header required" }, 411);
  }
  if (size > MAX_FILE_SIZE) {
    return c.json(
      { error: `File too large. Max size: ${MAX_FILE_SIZE / 1024 / 1024}MB` },
      413
    );
  }

  try {
    const row = await c.env.DB.prepare(
      "SELECT r2_key, filename, content_type, expires_at, deleted_at FROM drops WHERE id = ?"
    )
      .bind(id)
      .first<{ r2_key: string; filename: string; content_type: string; expires_at: number; deleted_at: number | null }>();

    if (!row) {
      return c.json({ error: "Drop not found" }, 404);
    }
    if (row.deleted_at) {
      return c.json({ error: "Drop has been deleted" }, 410);
    }
    if (row.expires_at < Math.floor(Date.now() / 1000)) {
      return c.json({ error: "Drop has expired" }, 410);
    }

    await c.env.BUCKET.put(row.r2_key, body, {
      httpMetadata: {
        contentType: row.content_type,
        contentDisposition: `attachment; filename="${row.filename}"`,
      },
    });

    await c.env.DB.prepare("UPDATE drops SET size = ? WHERE id = ?")
      .bind(size, id)
      .run();

    return c.json({ ok: true, id });
  } catch (e) {
    console.error("PUT /upload error:", e);
    return c.json({ error: "Upload failed" }, 500);
  }
});

// POST /upload/:id - Upload file via multipart/form-data (Swagger UI compatible)
app.post("/upload/:id", async (c) => {
  const id = c.req.param("id");

  let file: File | null = null;
  try {
    const formData = await c.req.formData();
    file = formData.get("file") as File | null;
  } catch (e) {
    console.error("Form parse error:", e);
    return c.json({ error: "Invalid form data" }, 400);
  }

  if (!file || typeof file === "string") {
    return c.json({ error: "No file in form. Use form field 'file'." }, 400);
  }

  const size = file.size;
  if (size > MAX_FILE_SIZE) {
    return c.json(
      { error: `File too large. Max size: ${MAX_FILE_SIZE / 1024 / 1024}MB` },
      413
    );
  }

  try {
    const row = await c.env.DB.prepare(
      "SELECT r2_key, filename, content_type, expires_at, deleted_at FROM drops WHERE id = ?"
    )
      .bind(id)
      .first<{ r2_key: string; filename: string; content_type: string; expires_at: number; deleted_at: number | null }>();

    if (!row) {
      return c.json({ error: "Drop not found" }, 404);
    }
    if (row.deleted_at) {
      return c.json({ error: "Drop has been deleted" }, 410);
    }
    if (row.expires_at < Math.floor(Date.now() / 1000)) {
      return c.json({ error: "Drop has expired" }, 410);
    }

    const body = await file.arrayBuffer();
    await c.env.BUCKET.put(row.r2_key, body, {
      httpMetadata: {
        contentType: row.content_type,
        contentDisposition: `attachment; filename="${row.filename}"`,
      },
    });

    await c.env.DB.prepare("UPDATE drops SET size = ? WHERE id = ?")
      .bind(size, id)
      .run();

    return c.json({ ok: true, id });
  } catch (e) {
    console.error("POST /upload error:", e);
    return c.json({ error: "Upload failed" }, 500);
  }
});

// GET /d/:token - Public download
app.get("/d/:token", async (c) => {
  const token = c.req.param("token");

  try {
    const row = await c.env.DB.prepare(
      "SELECT id, r2_key, filename, content_type, expires_at, deleted_at FROM drops WHERE token = ?"
    )
      .bind(token)
      .first<{ id: string; r2_key: string; filename: string; content_type: string; expires_at: number; deleted_at: number | null }>();

    if (!row) {
      return c.json({ error: "Not found" }, 404);
    }
    if (row.deleted_at) {
      return c.json({ error: "File has been deleted" }, 410);
    }
    if (row.expires_at < Math.floor(Date.now() / 1000)) {
      return c.json({ error: "File has expired" }, 410);
    }

    const object = await c.env.BUCKET.get(row.r2_key);
    if (!object) {
      return c.json({ error: "File not found in storage" }, 404);
    }

    // Push download event to queue for async counter update
    await c.env.DOWNLOAD_EVENTS_QUEUE.send({
      dropId: row.id,
      type: "download",
    });

    const headers = new Headers();
    headers.set(
      "Content-Disposition",
      `attachment; filename="${row.filename}"`
    );
    headers.set("Content-Type", row.content_type);
    if (object.size) {
      headers.set("Content-Length", String(object.size));
    }

    return new Response(object.body, {
      status: 200,
      headers,
    });
  } catch (e) {
    console.error("GET /d/:token error:", e);
    return c.json({ error: "Download failed" }, 500);
  }
});

// DELETE /drops/:id - Soft delete (requires admin secret)
app.delete("/drops/:id", async (c) => {
  const auth = c.req.header("Authorization");
  const expected = `Bearer ${c.env.ADMIN_SECRET}`;
  if (auth !== expected) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const id = c.req.param("id");

  try {
    const result = await c.env.DB.prepare(
      "UPDATE drops SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL"
    )
      .bind(Math.floor(Date.now() / 1000), id)
      .run();

    if (result.meta.changes === 0) {
      return c.json({ error: "Drop not found or already deleted" }, 404);
    }

    return c.json({ ok: true });
  } catch (e) {
    console.error("DELETE /drops error:", e);
    return c.json({ error: "Delete failed" }, 500);
  }
});

// GET /stats/top - Top 10 downloaded files (KV cache 60s)
app.get("/stats/top", async (c) => {
  const cacheKey = "stats:top";

  try {
    const cached = await c.env.CACHE.get(cacheKey);
    if (cached) {
      return c.json(JSON.parse(cached));
    }

    const { results } = await c.env.DB.prepare(
      "SELECT id, token, filename, download_count, created_at FROM drops WHERE deleted_at IS NULL ORDER BY download_count DESC LIMIT 10"
    ).all<{ id: string; token: string; filename: string; download_count: number; created_at: number }>();

    const data = { items: results };

    await c.env.CACHE.put(cacheKey, JSON.stringify(data), {
      expirationTtl: STATS_CACHE_TTL,
    });

    return c.json(data);
  } catch (e) {
    console.error("GET /stats/top error:", e);
    return c.json({ error: "Failed to fetch stats" }, 500);
  }
});

// Health check
app.get("/", (c) => c.json({ service: "devdrop-api", status: "ok" }));

export default app;
