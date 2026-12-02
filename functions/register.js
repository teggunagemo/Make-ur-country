async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const { id, password, countryid } = await request.json();
    if (!id || !password) {
      return Response.json({ error: "IDとパスワードは必須です" }, { status: 400 });
    }

    const hashedPassword = await hashPassword(password);
    await env.DB.prepare("INSERT INTO account (id, password, countryid) VALUES (?, ?, ?)")
      .bind(id, hashedPassword, countryid || null)
      .run();

    return Response.json({ success: true }, { status: 201 });
  } catch (err) {
    if (err.message?.includes("UNIQUE constraint failed")) {
      return Response.json({ error: "このIDはすでに使用されています" }, { status: 409 });
    }
    return Response.json({ error: "サーバーエラー" }, { status: 500 });
  }
}
