import { DurableObject } from "cloudflare:workers";

async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ==========================================
// 1. Durable Object（countries & world_map と連携＆毎分実行）
// ==========================================
export class GameWorld extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.countries = new Map(); // 全国家データ（キーは id）
    this.worldmap = [];         // 100×100の二次元配列 worldmap[y][x]
    this.dirtyRows = new Set(); // 変化があったY座標（行番号）を記録

    // 起動時にSupabaseからデータを復元し、1分タイマーをセット
    ctx.blockConcurrencyWhile(async () => {
      await this.loadFromSupabase();
      const currentAlarm = await ctx.storage.getAlarm();
      if (!currentAlarm) {
        await ctx.storage.setAlarm(Date.now() + 60_000);
      }
    });
  }

  // /start-world へのアクセス応答
  async fetch() {
        const url = new URL(request.url);

    // マップ全体と国一覧をJSONで返す
    if (url.pathname === "/map") {
      return Response.json({
        worldmap: this.worldmap,
        countries: Array.from(this.countries.values()),
      });
    }
    return new Response(
      `OK. Loaded ${this.countries.size} countries and ${this.worldmap.length} map rows.`
    );
  }

  // 1分ごとに自動実行されるメイン処理
  async alarm() {
    try {
      // ① ここでゲーム内の毎分計算（国の処理・マップの書き換え）を行う
      this.updateGameLogic();

      // ② Supabaseの countries と world_map（変化した行のみ）へ書き込み
      await this.saveCountriesToSupabase();
      await this.saveDirtyMapRowsToSupabase();
    } catch (err) {
      console.error("毎分処理エラー:", err);
    } finally {
      // ③ 必ず次の1分後（60,000ミリ秒後）のアラームを再セット
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }

  // 起動時にSupabaseから countries と world_map の両方を読み込む
  async loadFromSupabase() {
    const headers = {
      "apikey": this.env.SUPABASE_SERVICE_KEY,
      "Authorization": `Bearer ${this.env.SUPABASE_SERVICE_KEY}`,
    };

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
    }

    // 2. world_map テーブルの読み込み（yの昇順で100行）
    const mapRes = await fetch(
      `${this.env.SUPABASE_URL}/rest/v1/world_map?select=y,cols&order=y.asc`,
      { headers }
    );
    if (mapRes.ok) {
      const mapRows = await mapRes.json();
      this.worldmap = mapRows.map((row) => row.cols);
    }
  }

  // マップの1マスを書き換えるときの便利関数（変化したY行を自動記録）
  setTile(x, y, hexValue) {
    if (this.worldmap[y] && this.worldmap[y][x] !== hexValue) {
      this.worldmap[y][x] = hexValue;
      this.dirtyRows.add(y);
    }
  }

  // 毎分のゲーム更新処理（ここにルールを書いていきます）
  updateGameLogic() {
    const now = new Date().toISOString();
    for (const country of this.countries.values()) {
      // 例：首都HPを回復させるなど
      // country.shutohp += 1;
      country.updated_at = now;
    }

    // マップを書き換えるときは以下のように setTile を使うと自動でSupabaseに保存されます
    // 例: this.setTile(10, 20, "10F20");
  }

  // Supabaseの countries テーブルへ書き込み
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

  // Supabaseの world_map テーブルへ（変化したY行だけ）書き込み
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
                localStorage.setItem("myUserId", id);
          localStorage.setItem("myCountryId", data.territory.countryid);
          localStorage.setItem("myShutoX", data.territory.shutox);
          localStorage.setItem("myShutoY", data.territory.shutoy);

          // game.html へ移動
          window.location.href = "game.html";
    } else {
      throw new Error(`world_map保存失敗: ${await response.text()}`);
    }
  }


    // 新規アカウント作成時に重複しないcountryidを自動採番し、3×3の初期領土を発生させる
  async foundNewCountry(userId, countryName) {
        if (!this.worldmap || this.worldmap.length === 0) {
      await this.loadFromSupabase();
    }
    if (!this.worldmap || this.worldmap.length === 0) {
      throw new Error("Supabaseからworld_mapを読み込めませんでした（データ0件またはAPIキーを確認してください）");
    }
    // 0. すでに使われている countryid を集めて、未使用の番号（1〜255）を自動決定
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

    // 1. 他国の領土と被らないランダムな中心座標 (cx, cy) を探す（1〜98）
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

    // 2. 自動採番した countryid（1〜255）を2桁の16進数に変換（例: 1 -> "01", 15 -> "0F"）
    const ownerHex = (assignedCountryId & 0xFF).toString(16).toUpperCase().padStart(2, "0");

    // 3. 3×3マスの領土を塗り替える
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

    // 4. countries マップに新しい国データを追加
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
  // 新規アカウント作成時に重複しないcountryidを自動採番し、3×3の初期領土を発生させる
  async foundNewCountry(userId, countryName) {
    // 0. すでに使われている countryid を集めて、未使用の番号（1〜255）を自動決定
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

    // 1. 他国の領土と被らないランダムな中心座標 (cx, cy) を探す（1〜98）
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

    // 2. 自動採番した countryid（1〜255）を2桁の16進数に変換（例: 1 -> "01", 15 -> "0F"）
    const ownerHex = (assignedCountryId & 0xFF).toString(16).toUpperCase().padStart(2, "0");

    // 3. 3×3マスの領土を塗り替える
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

    // 4. countries マップに新しい国データを追加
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

}

// ==========================================
// 2. Worker本体（API窓口）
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
    // ① アカウント登録（重複しないcountryidを自動採番 ＋ 3×3領土発生 ＋ D1へ保存）
    if (url.pathname === "/register" && request.method === "POST") {
      try {
        const { id, password, countryname } = await request.json();

        if (!id || !password) {
          return Response.json(
            { error: "IDとパスワードは必須です" },
            { status: 400, headers: corsHeaders }
          );
        }

        // 先にD1でIDの重複チェックを行う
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

        // 1. Durable Objectで重複しないcountryidを自動採番し、3×3の初期領土を生成
        const worldId = env.GAME_WORLD.idFromName("main-world");
        const stub = env.GAME_WORLD.get(worldId);
        const territory = await stub.foundNewCountry(
          id,
          countryname || `${id}の国`
        );

        // 2. 発行された countryid と一緒にD1のaccountテーブルへ保存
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


    // ② Durable Objectの毎分タイマーを起動（GET /start-world）
    if (url.pathname === "/start-world") {
          // ③ 現在の100×100マップと国一覧を取得（GET /map）
    if (url.pathname === "/map" && request.method === "GET") {
      const id = env.GAME_WORLD.idFromName("main-world");
      const stub = env.GAME_WORLD.get(id);
      const res = await stub.fetch(request);
      const data = await res.json();
      return Response.json(data, { headers: corsHeaders });
    }

    }

    return new Response("Not Found", { status: 404, headers: corsHeaders });
  },
};
