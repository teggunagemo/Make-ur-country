async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(request, env) {
    // GitHub Pagesからのアクセスを許可する設定（CORS）
    const corsHeaders = {
      "Access-Control-Allow-Origin": "https://teggunagemo.github.io",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    // ブラウザが事前に送ってくる確認リクエスト（プリフライト）にOKを返す
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // "/register" へのPOSTリクエストを受け取ったときの登録処理
    if (url.pathname === "/register" && request.method === "POST") {
      try {
        const { id, password, countryid } = await request.json();

        if (!id || !password) {
          return Response.json(
            { error: "IDとパスワードは必須です" },
            { status: 400, headers: corsHeaders }
          );
        }

        const hashedPassword = await hashPassword(password);

        await env.DB.prepare(
          "INSERT INTO account (id, password, countryid) VALUES (?, ?, ?)"
        )
          .bind(id, hashedPassword, countryid || null)
          .run();

        return Response.json(
          { success: true },
          { status: 201, headers: corsHeaders }
        );
      } catch (err) {
        if (err.message?.includes("UNIQUE constraint failed")) {
          return Response.json(
            { error: "このIDはすでに使用されています" },
            { status: 409, headers: corsHeaders }
          );
        }
        return Response.json(
          { error: "サーバーエラーが発生しました" },
          { status: 500, headers: corsHeaders }
        );
      }
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders });
  },
};
