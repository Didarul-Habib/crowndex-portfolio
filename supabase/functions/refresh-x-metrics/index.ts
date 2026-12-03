import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://crowndex.pages.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4174",
  "http://127.0.0.1:4174",
];

type WorkRow = {
  id: string;
  url: string;
};

function response(
  body: Record<string, unknown>,
  status: number,
  origin: string,
  allowed: boolean,
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  if (allowed && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] =
      "authorization, x-client-info, apikey, content-type, x-supabase-api-version";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Max-Age"] = "86400";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function metric(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function postIdFromUrl(value: string) {
  return /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[^/?#]+|i\/web)\/status\/(\d{2,20})(?=[/?#]|$)/i.exec(value)?.[1];
}

function publishedAtFromPost(post: Record<string, unknown>) {
  if (typeof post.created_at === "string") {
    const date = new Date(post.created_at);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  if (typeof post.created_timestamp === "number" && Number.isFinite(post.created_timestamp)) {
    const date = new Date(post.created_timestamp * 1000);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
}

async function refreshOne(
  admin: SupabaseClient,
  row: WorkRow,
  batchSignal: AbortSignal,
) {
  const statusId = postIdFromUrl(row.url);
  if (!statusId) throw new Error("No valid X status ID is saved for this project.");

  const apiUrl = `https://api.fxtwitter.com/2/status/${statusId}`;
  const upstream = await fetch(apiUrl, {
    headers: {
      "Accept": "application/json",
      "User-Agent": "CrownDEXPortfolio/4.0 (+https://crowndex.pages.dev)",
    },
    signal: AbortSignal.any([batchSignal, AbortSignal.timeout(15000)]),
  });

  const payload = await upstream.json().catch(() => null) as Record<string, unknown> | null;
  if (!upstream.ok || !payload || (typeof payload.code === "number" && payload.code !== 200)) {
    const message = typeof payload?.message === "string"
      ? payload.message
      : `FxTwitter returned HTTP ${upstream.status}`;
    throw new Error(message);
  }

  const post = (
    payload.status ??
    payload.tweet ??
    (payload.thread as Record<string, unknown> | undefined)?.status ??
    payload.data
  ) as Record<string, unknown> | undefined;

  if (!post || post.type === "tombstone" || post.id !== statusId) {
    throw new Error("FxEmbed did not return the requested public X post.");
  }

  const metrics = {
    x_views: metric(post.views),
    x_likes: metric(post.likes),
    x_comments: metric(post.replies),
    x_reposts: metric(post.reposts ?? post.retweets),
    x_bookmarks: metric(post.bookmarks),
    x_published_at: publishedAtFromPost(post),
  };
  if (Object.values(metrics).every(value => value === undefined)) {
    throw new Error("FxEmbed returned no engagement metrics or publish date.");
  }

  const fetchedAt = new Date().toISOString();
  const { data, error } = await admin.from("portfolio_works")
    .update({
      ...metrics,
      x_metrics_fetched_at: fetchedAt,
      x_metrics_source: "FxEmbed / FxTwitter API v2 (unofficial)",
    })
    .eq("id", row.id)
    .eq("url", row.url)
    .select("id")
    .maybeSingle();

  if (error) throw new Error("Could not save X metrics for this project.");
  if (!data) throw new Error("The project or its X URL changed during refresh.");

  return { id: row.id, fetchedAt };
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  const allowedOrigins = [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(Deno.env.get("CROWNDEX_ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map(value => value.trim())
      .filter(Boolean),
  ];
  const originAllowed = !origin || allowedOrigins.includes(origin);

  if (request.method === "OPTIONS") {
    return originAllowed
      ? response({ ok: true }, 200, origin, true)
      : response({ error: "Origin not allowed." }, 403, origin, false);
  }

  if (!originAllowed) return response({ error: "Origin not allowed." }, 403, origin, false);
  if (request.method !== "POST") return response({ error: "Method not allowed." }, 405, origin, true);

  const authHeader = request.headers.get("Authorization") ?? "";
  const accessToken = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return response({ error: "Sign in as a CrownDEX administrator first." }, 401, origin, true);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return response({ error: "Supabase function environment is not configured." }, 503, origin, true);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userResult, error: userError } = await admin.auth.getUser(accessToken);
  if (userError || !userResult.user) {
    return response({ error: "Your admin session is invalid or expired. Sign in again." }, 401, origin, true);
  }

  const { data: adminRow, error: adminError } = await admin
    .from("admin_users")
    .select("user_id")
    .eq("user_id", userResult.user.id)
    .maybeSingle();

  if (adminError) return response({ error: "Could not verify CrownDEX administrator access." }, 500, origin, true);
  if (!adminRow) return response({ error: "Administrator access is required." }, 403, origin, true);

  let input: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    input = body as Record<string, unknown>;
  } catch {
    return response({ error: "Invalid request body." }, 400, origin, true);
  }

  const workId = typeof input.workId === "string" ? input.workId.trim() : "";
  const refreshAll = input.all === true;
  if ((!workId && !refreshAll) || (workId && refreshAll)) {
    return response({ error: "Specify one workId or set all=true." }, 400, origin, true);
  }

  let query = admin
    .from("portfolio_works")
    .select("id,url")
    .not("url", "is", null)
    .neq("url", "");

  if (workId) query = query.eq("id", workId);

  const { data: rows, error: queryError } = await query
    .order("sort_order", { ascending: true })
    .limit(workId ? 1 : 80);

  if (queryError) return response({ error: `Could not load portfolio projects: ${queryError.message}` }, 500, origin, true);
  if (workId && (!rows || rows.length === 0)) {
    return response({ error: "Project not found or it has no original X post URL." }, 404, origin, true);
  }

  const refreshed: Record<string, unknown>[] = [];
  const failed: Record<string, unknown>[] = [];
  let cursor = 0;
  const batchSignal = AbortSignal.timeout(75000);

  const workers = Array.from({ length: Math.min(4, rows?.length ?? 0) }, async () => {
    while (cursor < (rows?.length ?? 0)) {
      const index = cursor++;
      const row = rows![index] as WorkRow;
      try {
        refreshed.push(await refreshOne(admin, row, batchSignal));
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 400);
        failed.push({ id: row.id, error: message });
      }
    }
  });

  await Promise.all(workers);

  return response({
    ok: failed.length === 0,
    total: rows?.length ?? 0,
    refreshed,
    failed,
    source: "FxEmbed / FxTwitter API v2 (unofficial)",
  }, 200, origin, true);
});
