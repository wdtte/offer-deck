import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// Mirror src/logos.rs. Keep a digest of the exact source including query parameters,
// never expose signed URLs and never fetch an image on a cache miss.
export function imageKey(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return;
  try {
    const url = new URL(raw, "https://img.bosszhipin.com/");
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !(
        /^(?:img[12]?\.bosszhipin\.com|img\.zhipin\.com)$/.test(url.hostname) ||
        url.hostname.endsWith(".bczcdn.com")
      ) ||
      url.pathname === "/"
    )
      return;
    url.protocol = "https:";
    return createHash("sha256").update(url.href).digest("hex");
  } catch {
    return;
  }
}

function dataUrl(blob) {
  if (!(blob instanceof Uint8Array) || !blob.length || blob.length > 524288) return null;
  const bytes = Buffer.from(blob);
  const mime =
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      ? "png"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff"
        ? "jpeg"
        : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
          ? "webp"
          : null;
  return mime ? "data:image/" + mime + ";base64," + bytes.toString("base64") : null;
}

function cached(db, table, column, identity, expected) {
  if (!identity) return null;
  try {
    const rows = db
      .prepare(
        `SELECT source,image FROM ` +
          table +
          ` WHERE ` +
          column +
          ` = ? COLLATE BINARY
      AND typeof(image)='blob' AND length(image) BETWEEN 1 AND 524288 LIMIT 2`,
      )
      .all(identity);
    if (rows.length !== 1) return null;
    const digest = imageKey(rows[0].source);
    return digest && (!expected || digest === expected) ? dataUrl(rows[0].image) : null;
  } catch {
    return null;
  }
}

// The desktop logo cache is keyed by display name, not brand ID. The current
// listing must independently attest to the same image. Avatar keys are exact.
export function cachedImages(path, job) {
  const images = { logo: null, avatar: null };
  if (!path || (!job.recruiterId && !(job.companyId && job.logoKey))) return images;
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100");
    if (job.companyId && job.company && job.logoKey)
      images.logo = cached(db, "company_logos", "company", job.company, job.logoKey);
    if (job.avatarKey !== false && job.recruiterId && /^[\w-]{1,128}$/.test(job.recruiterId))
      images.avatar = cached(db, "recruiter_avatars", "recruiter_key", job.recruiterId, job.avatarKey);
  } catch {
    // An absent or busy desktop cache must not make a job unavailable.
  } finally {
    db?.close();
  }
  return images;
}
