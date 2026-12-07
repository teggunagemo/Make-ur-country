import { DurableObject } from "cloudflare:workers";

async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ==========================================
// 1. Durable Object（ゲーム世界の管理・毎分実行）
// ==========================================
export class GameWorld extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.countries = new Map();
    this.worldmap = [];
    this.dirtyRows = new Set();
    this.lastError = null;

    ctx.blockConcurrencyWhile(async () => {
      await this.loadFromSupabase();
      const currentAlarm = await ctx.storage.getAlarm();
      if (!currentAlarm) {
        await ctx.storage.setAlarm(Date.now() + 60_000);
      }
    });
  }
  getCountryByUserId(userId) {
    return this.countries.get(userId) || null;
  }
  // Worker本体からの内部呼び出し窓口
  async fetch(request) {
    const url = new URL(request.url);

    // マップが空なら再読み込みを試す
    if (this.worldmap.length === 0) {
      await this.loadFromSupabase();
    }

    // マップと国一覧をJSONで返す
    if (url.pathname === "/map") {
      return Response.json({
        worldmap: this.worldmap,
        countries: Array.from(this.countries.values()),
      });
    }

    // /start-world への応答（読み込み行数とエラー状況を表示）
    return new Response(
      `OK. Loaded ${this.countries.size} countries and ${this.worldmap.length} map rows. Error: ${this.lastError || "なし"}`
    );
  }

  // 1分ごとに自動実行される処理
  async alarm() {
    try {
      this.updateGameLogic();
      await this.saveCountriesToSupabase();
      await this.saveDirtyMapRowsToSupabase();
    } catch (err) {
      console.error("毎分処理エラー:", err);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }

  // Supabaseから countries と world_map を読み込む
  async loadFromSupabase() {
    const headers = {
      "apikey": this.env.SUPABASE_SERVICE_KEY,
      "Authorization": `Bearer ${this.env.SUPABASE_SERVICE_KEY}`,
    };

    try {
      // 1. countries テーブルの読み込み
      const countriesRes = await fetch(
        `${this.env.SUPABASE_URL}/rest/v1/countries?select=*`,
        { headers }
      );
      if (countriesRes.ok) {
        const countryRows = await countriesRes.json();
        this.countries.clear();
        for (const row of countryRows) {
          this.countries.set(row.id, row);
        }
      } else {
        this.lastError = `countries読込失敗(${countriesRes.status}): ${await countriesRes.text()}`;
      }

      // 2. world_map テーブルの読み込み（yの昇順で100行）
      const mapRes = await fetch(
        `${this.env.SUPABASE_URL}/rest/v1/world_map?select=y,cols&order=y.asc`,
        { headers }
      );
      if (mapRes.ok) {
        const mapRows = await mapRes.json();
        this.worldmap = mapRows.map((row) => row.cols);
        if (this.worldmap.length > 0) {
          this.lastError = null;
        }
      } else {
        this.lastError = `world_map読込失敗(${mapRes.status}): ${await mapRes.text()}`;
      }
    } catch (e) {
      this.lastError = `通信例外: ${e.message}`;
    }
  }

  // 新規アカウント作成時に重複しないcountryidを自動採番し、3×3の初期領土を発生させる
  async foundNewCountry(userId, countryName) {
    if (!this.worldmap || this.worldmap.length === 0) {
      await this.loadFromSupabase();
    }
    if (!this.worldmap || this.worldmap.length === 0) {
      throw new Error(`マップデータが空です (${this.lastError || "world_mapが0行"})`);
    }

    // 未使用の countryid（1〜255）を自動決定
    const usedIds = new Set();
    for (const c of this.countries.values()) {
      usedIds.add(Number(c.countryid));
    }

    let assignedCountryId = null;
    for (let id = 1; id <= 255; id++) {
      if (!usedIds.has(id)) {
        assignedCountryId = id;
        break;
      }
    }
    if (assignedCountryId === null) {
      throw new Error("参加上限（255カ国）に達しています");
    }

    // 他国の領土と被らないランダムな中心座標 (cx, cy) を探す（1〜98）
    let cx = 50, cy = 50;
    let found = false;

    for (let attempt = 0; attempt < 200; attempt++) {
      const rx = Math.floor(Math.random() * 98) + 1;
      const ry = Math.floor(Math.random() * 98) + 1;

      let isEmpty = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tile = this.worldmap[ry + dy]?.[rx + dx];
          if (!tile || tile.slice(1, 3) !== "00") {
            isEmpty = false;
            break;
          }
        }
        if (!isEmpty) break;
      }

      if (isEmpty) {
        cx = rx;
        cy = ry;
        found = true;
        break;
      }
    }

    if (!found) {
      throw new Error("マップに空き地がありません");
    }

    const ownerHex = (assignedCountryId & 0xFF).toString(16).toUpperCase().padStart(2, "0");

    // 3×3マスの領土を塗り替える
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = cx + dx;
        const ty = cy + dy;
        const currentTile = this.worldmap[ty][tx];
        const terrainHex = currentTile.slice(0, 1);
        const unitHex = (dx === 0 && dy === 0) ? "01" : "00";

        this.setTile(tx, ty, `${terrainHex}${ownerHex}${unitHex}`);
      }
    }

    this.countries.set(userId, {
      id: userId,
      countryname: countryName || `${userId}の国`,
      countryid: assignedCountryId,
      shutox: cx,
      shutoy: cy,
      shutohp: 100,
      updated_at: new Date().toISOString(),
    });

    return {
      countryid: assignedCountryId,
      shutox: cx,
      shutoy: cy,
    };
  }

  setTile(x, y, hexValue) {
    if (this.worldmap[y] && this.worldmap[y][x] !== hexValue) {
      this.worldmap[y][x] = hexValue;
      this.dirtyRows.add(y);
    }
  }

  updateGameLogic() {
    const now = new Date().toISOString();
    for (const country of this.countries.values()) {
      country.updated_at = now;
    }
  }

  async saveCountriesToSupabase() {
    const rowsToSave = Array.from(this.countries.values());
    if (rowsToSave.length === 0) return;

    const response = await fetch(`${this.env.SUPABASE_URL}/rest/v1/countries`, {
      method: "POST",
      headers: {
        "apikey": this.env.SUPABASE_SERVICE_KEY,
        "Authorization": `Bearer ${this.env.SUPABASE_SERVICE_KEY}`,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates",
      },
      body: JSON.stringify(rowsToSave),
    });

    if (!response.ok) {
      throw new Error(`countries保存失敗: ${await response.text()}`);
    }
  }

  async saveDirtyMapRowsToSupabase() {
    if (this.dirtyRows.size === 0) return;

    const now = new Date().toISOString();
    const rowsToUpdate = [];

    for (const y of this.dirtyRows) {
      rowsToUpdate.push({
        y: y,
        cols: this.worldmap[y],
        updated_at: now,
      });
    }

    const response = await fetch(`${this.env.SUPABASE_URL}/rest/v1/world_map`, {
      method: "POST",
      headers: {
        "apikey": this.env.SUPABASE_SERVICE_KEY,
        "Authorization": `Bearer ${this.env.SUPABASE_SERVICE_KEY}`,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates",
      },
      body: JSON.stringify(rowsToUpdate),
    });

    if (response.ok) {
      this.dirtyRows.clear();
    } else {
      throw new Error(`world_map保存失敗: ${await response.text()}`);
    }
  }
}

// ==========================================
// 2. Worker本体（外部からのアクセス窓口）
// ==========================================
export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "https://teggunagemo.github.io",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // ① アカウント登録（POST /register）
    if (url.pathname === "/register" && request.method === "POST") {
      try {
        const { id, password, countryname } = await request.json();

        if (!id || !password) {
          return Response.json(
            { error: "IDとパスワードは必須です" },
            { status: 400, headers: corsHeaders }
          );
        }

        const existingUser = await env.DB.prepare(
          "SELECT id FROM account WHERE id = ?"
        )
          .bind(id)
          .first();

        if (existingUser) {
          return Response.json(
            { error: "このIDはすでに使用されています" },
            { status: 409, headers: corsHeaders }
          );
        }

        const worldId = env.GAME_WORLD.idFromName("main-world");
        const stub = env.GAME_WORLD.get(worldId);
        const territory = await stub.foundNewCountry(
          id,
          countryname || `${id}の国`
        );

        const hashedPassword = await hashPassword(password);
        await env.DB.prepare(
          "INSERT INTO account (id, password, countryid) VALUES (?, ?, ?)"
        )
          .bind(id, hashedPassword, territory.countryid)
          .run();

        return Response.json(
          { success: true, territory },
          { status: 201, headers: corsHeaders }
        );
      } catch (err) {
        return Response.json(
          { error: err.message || "サーバーエラーが発生しました" },
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // ② Durable Objectの起動・状態確認（GET /start-world）
    if (url.pathname === "/start-world") {
      const id = env.GAME_WORLD.idFromName("main-world");
      const stub = env.GAME_WORLD.get(id);
      const res = await stub.fetch(request);
      const text = await res.text();
      return new Response(text, { headers: corsHeaders });
    }

    // ③ 100×100マップと国一覧の取得（GET /map）
    if (url.pathname === "/map" && request.method === "GET") {
      const id = env.GAME_WORLD.idFromName("main-world");
      const stub = env.GAME_WORLD.get(id);
      const res = await stub.fetch(request);
      const data = await res.json();
return Response.json(data, { headers: corsHeaders });
        // ログイン認証（POST /login）
    if (url.pathname === "/login" && request.method === "POST") {
      try {
        const { id, password } = await request.json();

        if (!id || !password) {
          return Response.json(
            { error: "IDとパスワードを入力してください" },
            { status: 400, headers: corsHeaders }
          );
        }

        // 1. D1のaccountテーブルからIDに一致するユーザーを取得
        const user = await env.DB.prepare(
          "SELECT id, password, countryid FROM account WHERE id = ?"
        )
          .bind(id)
          .first();

        // ユーザーが存在しない場合
        if (!user) {
          return Response.json(
            { error: "IDまたはパスワードが間違っています" },
            { status: 401, headers: corsHeaders }
          );
        }

        // 2. 入力されたパスワードをハッシュ化してD1のハッシュ値と照合
        const hashedInput = await hashPassword(password);
        if (hashedInput !== user.password) {
          return Response.json(
            { error: "IDまたはパスワードが間違っています" },
            { status: 401, headers: corsHeaders }
          );
        }

        // 3. Durable Objectから最新の首都座標（shutox, shutoy）を取得
        const worldId = env.GAME_WORLD.idFromName("main-world");
        const stub = env.GAME_WORLD.get(worldId);
        const country = await stub.getCountryByUserId(id);

        return Response.json(
          {
            success: true,
            user: {
              id: user.id,
              countryid: user.countryid,
              shutox: country ? country.shutox : -1,
              shutoy: country ? country.shutoy : -1,
            },
          },
          { status: 200, headers: corsHeaders }
        );
      } catch (err) {
        return Response.json(
          { error: "ログイン処理中にエラーが発生しました" },
          { status: 500, headers: corsHeaders }
        );
      }
    }
}
return new Response("Not Found", { status: 404, headers: corsHeaders });
},
};
