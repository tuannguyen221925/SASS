// supabase/functions/ai-chat/index.ts
// Edge Function: proxy gọi OpenRouter để chat hỏi-đáp dựa trên ghi chú của người dùng.
// API key OpenRouter được lưu ở server (Supabase secret), KHÔNG bao giờ gửi ra frontend.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Đổi model tại đây nếu muốn (xem danh sách tại https://openrouter.ai/models)
const OPENROUTER_MODEL = Deno.env.get("OPENROUTER_MODEL") || "deepseek/deepseek-chat";
const MAX_NOTES_IN_CONTEXT = 40;
const MAX_CONTEXT_CHARS = 12000;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const OPENROUTER_API_KEY = Deno.env.get("OPENROUTER_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    if (!OPENROUTER_API_KEY) {
      return jsonResponse({ error: "Chưa cấu hình OPENROUTER_API_KEY trên server." }, 500);
    }

    // Xác thực người dùng qua JWT gửi kèm từ supabaseClient.functions.invoke()
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace("Bearer ", "");
    if (!jwt) {
      return jsonResponse({ error: "Thiếu token xác thực. Vui lòng đăng nhập lại." }, 401);
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(jwt);
    if (authError || !authData?.user) {
      return jsonResponse({ error: "Token không hợp lệ hoặc đã hết hạn." }, 401);
    }
    const authId = authData.user.id;

    // Map auth_id -> app_users.id (bảng users nội bộ của app)
    const { data: appUser, error: appUserError } = await supabaseAdmin
      .from("app_users")
      .select("id, username")
      .eq("auth_id", authId)
      .maybeSingle();

    if (appUserError || !appUser) {
      return jsonResponse({ error: "Không tìm thấy hồ sơ người dùng." }, 404);
    }

    const body = await req.json();
    const userMessage: string = (body?.message || "").toString().trim();
    const history: Array<{ role: string; content: string }> = Array.isArray(body?.history)
      ? body.history
      : [];

    if (!userMessage) {
      return jsonResponse({ error: "Thiếu nội dung câu hỏi." }, 400);
    }

    // Lấy ghi chú gần nhất của user làm ngữ cảnh (RAG đơn giản, không dùng vector search)
    const { data: notes, error: notesError } = await supabaseAdmin
      .from("kho_luu_tru")
      .select("noi_dung, category, file_name, created_at")
      .eq("user_id", appUser.id)
      .order("created_at", { ascending: false })
      .limit(MAX_NOTES_IN_CONTEXT);

    if (notesError) {
      return jsonResponse({ error: "Lỗi khi truy vấn ghi chú: " + notesError.message }, 500);
    }

    let contextText = (notes || [])
      .map((n, i) => {
        const cat = n.category ? ` [${n.category}]` : "";
        const file = n.file_name ? ` (đính kèm file: ${n.file_name})` : "";
        return `${i + 1}.${cat} ${n.noi_dung}${file}`;
      })
      .join("\n");

    if (contextText.length > MAX_CONTEXT_CHARS) {
      contextText = contextText.slice(0, MAX_CONTEXT_CHARS) + "\n...(đã cắt bớt do quá dài)";
    }

    const systemPrompt = `Bạn là trợ lý AI của ứng dụng "SaaS Storage VIP". Nhiệm vụ: trả lời câu hỏi của người dùng (${appUser.username}) DỰA TRÊN danh sách ghi chú của chính họ được cung cấp dưới đây. Nếu câu hỏi không liên quan đến ghi chú hoặc không tìm thấy thông tin phù hợp, hãy nói rõ là không tìm thấy trong dữ liệu đã lưu, đừng bịa đặt. Trả lời ngắn gọn, tiếng Việt, có thể trích dẫn số thứ tự ghi chú liên quan.

Danh sách ghi chú của người dùng (mới nhất trước):
${contextText || "(Người dùng chưa có ghi chú nào.)"}`;

    const messages = [
      { role: "system", content: systemPrompt },
      ...history.slice(-10), // giữ tối đa 10 lượt hội thoại gần nhất
      { role: "user", content: userMessage },
    ];

    const orResponse = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        // Hai header dưới đây theo khuyến nghị của OpenRouter (không bắt buộc nhưng nên có)
        "HTTP-Referer": "https://your-app-domain.example",
        "X-Title": "SaaS Storage VIP",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages,
        temperature: 0.4,
        max_tokens: 700,
      }),
    });

    if (!orResponse.ok) {
      const errText = await orResponse.text();
      return jsonResponse({ error: "Lỗi gọi OpenRouter: " + errText }, 502);
    }

    const orData = await orResponse.json();
    const reply = orData?.choices?.[0]?.message?.content?.trim() || "(Không có phản hồi từ mô hình.)";

    return jsonResponse({ reply });
  } catch (err) {
    return jsonResponse({ error: "Lỗi server: " + (err instanceof Error ? err.message : String(err)) }, 500);
  }
});

function jsonResponse(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
