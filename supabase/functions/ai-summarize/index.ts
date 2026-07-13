// supabase/functions/ai-summarize/index.ts
// Edge Function: tóm tắt + gợi ý danh mục cho một ghi chú (đã lưu, theo item_id)
// hoặc cho một đoạn nháp (text, chưa lưu — dùng để gợi ý danh mục trước khi bấm Lưu).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const OPENROUTER_MODEL = Deno.env.get("OPENROUTER_MODEL") || "deepseek/deepseek-chat";
const VALID_CATEGORIES = ["công việc", "học tập", "sáng tạo", "khác"];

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

    const { data: appUser, error: appUserError } = await supabaseAdmin
      .from("app_users")
      .select("id")
      .eq("auth_id", authData.user.id)
      .maybeSingle();

    if (appUserError || !appUser) {
      return jsonResponse({ error: "Không tìm thấy hồ sơ người dùng." }, 404);
    }

    const body = await req.json();
    const itemId: number | null = body?.item_id ?? null;
    let textToSummarize: string = (body?.text || "").toString().trim();
    let targetItem: any = null;

    // Trường hợp 1: tóm tắt một ghi chú đã lưu (kèm kiểm tra chủ sở hữu)
    if (itemId) {
      const { data: item, error: itemError } = await supabaseAdmin
        .from("kho_luu_tru")
        .select("id, user_id, noi_dung, file_name")
        .eq("id", itemId)
        .maybeSingle();

      if (itemError || !item) {
        return jsonResponse({ error: "Không tìm thấy ghi chú." }, 404);
      }
      if (item.user_id !== appUser.id) {
        return jsonResponse({ error: "Bạn không có quyền với ghi chú này." }, 403);
      }
      targetItem = item;
      textToSummarize = item.noi_dung || "";
      if (item.file_name) {
        textToSummarize += `\n(Tệp đính kèm: ${item.file_name})`;
      }
    }

    if (!textToSummarize) {
      return jsonResponse({ error: "Không có nội dung để tóm tắt." }, 400);
    }

    const systemPrompt = `Bạn là bộ máy phân loại & tóm tắt nội dung cho một ứng dụng lưu trữ ghi chú. CHỈ được trả lời DUY NHẤT một object JSON hợp lệ, không thêm chữ nào khác, không dùng markdown code block, đúng định dạng:
{"summary": "tóm tắt 1-2 câu ngắn gọn bằng tiếng Việt", "category": "một trong các giá trị: công việc | học tập | sáng tạo | khác"}`;

    const orResponse = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://your-app-domain.example",
        "X-Title": "SaaS Storage VIP",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: textToSummarize.slice(0, 6000) },
        ],
        temperature: 0.2,
        max_tokens: 250,
        // Lưu ý: KHÔNG dùng response_format:{type:"json_object"} vì không phải model/provider
        // nào trên OpenRouter cũng hỗ trợ (vd nhóm DeepSeek) — sẽ bị 400 từ upstream, mình chỉ
        // ép JSON qua system prompt + parse thủ công (kèm regex fallback ở dưới).
      }),
    });

    if (!orResponse.ok) {
      const errText = await orResponse.text();
      return jsonResponse({ error: "Lỗi gọi OpenRouter: " + errText }, 502);
    }

    const orData = await orResponse.json();
    let raw = orData?.choices?.[0]?.message?.content?.trim() || "{}";

    // Một số model (vd DeepSeek) hay bọc JSON trong ```json ... ``` dù đã dặn không làm vậy
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();

    let parsed: { summary?: string; category?: string } = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      // fallback nếu model lỡ trả kèm text thừa
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          parsed = JSON.parse(match[0]);
        } catch {
          // vẫn không parse được -> để trống, dùng giá trị mặc định bên dưới
        }
      }
    }

    const summary = (parsed.summary || "").toString().trim() || raw.slice(0, 200) || "(AI không trả về nội dung hợp lệ, vui lòng thử lại.)";
    let category = (parsed.category || "").toString().trim().toLowerCase();
    if (!VALID_CATEGORIES.includes(category)) category = "khác";

    // Nếu tóm tắt cho một ghi chú đã lưu -> ghi luôn kết quả vào DB
    if (targetItem) {
      const { error: updateError } = await supabaseAdmin
        .from("kho_luu_tru")
        .update({ ai_summary: summary, ai_category_suggestion: category })
        .eq("id", targetItem.id);

      if (updateError) {
        return jsonResponse({ error: "Lỗi khi lưu tóm tắt: " + updateError.message }, 500);
      }
    }

    return jsonResponse({ summary, category });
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
