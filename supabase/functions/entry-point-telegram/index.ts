// Supabase Edge Function: entry-point-telegram
// Sends only confirmed entry setups and early impulse-break signals.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const ALERTS_CRON_SECRET = Deno.env.get("ALERTS_CRON_SECRET")!;

const headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  "Content-Type": "application/json",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fmt(value: number) {
  return Number(value.toPrecision(10)).toString();
}

async function patchEvent(id: number, status: "sent" | "failed", error?: string) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/entry_signal_events?id=eq.${id}`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        status,
        error_message: error ?? null,
        sent_at: status === "sent" ? new Date().toISOString() : null,
      }),
    },
  );
  if (!response.ok) throw new Error(`Update event ${id}: ${await response.text()}`);
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !TELEGRAM_BOT_TOKEN || !ALERTS_CRON_SECRET) {
    return json({ error: "Missing server secrets" }, 500);
  }
  if (request.headers.get("x-alert-secret") !== ALERTS_CRON_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const pendingResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/entry_signal_events?select=id,user_id,symbol,side,signal_type,formation,entry_price,score,daily_direction,hourly_direction,reason,signal_time&status=eq.pending&order=created_at.asc&limit=100`,
      { headers },
    );
    if (!pendingResponse.ok) throw new Error(await pendingResponse.text());
    const events = await pendingResponse.json();

    let sent = 0, waitingForConnection = 0, failed = 0;
    for (const event of events) {
      const connectionResponse = await fetch(
        `${SUPABASE_URL}/rest/v1/telegram_connections?select=chat_id&user_id=eq.${encodeURIComponent(event.user_id)}&limit=1`,
        { headers },
      );
      if (!connectionResponse.ok) throw new Error(await connectionResponse.text());
      const connections = await connectionResponse.json();
      const chatId = connections[0]?.chat_id;
      if (!chatId) { waitingForConnection++; continue; }

      const confirmed = event.signal_type === "confirmed";
      const emoji = event.side === "LONG" ? "🟢" : "🔴";
      const kind = confirmed ? "ВХОД ПОДТВЕРЖДЁН" : "РАННИЙ ИМПУЛЬСНЫЙ СИГНАЛ";
      const message = [
        `${emoji} CryptoChart — ${kind}`,
        "",
        `Пара: ${event.symbol}`,
        `Направление: ${event.side}`,
        `Формация: ${event.formation}`,
        `Цена входа: ${fmt(Number(event.entry_price))}`,
        `Оценка: ${event.score}/100`,
        `Контекст D: ${event.daily_direction || "—"}`,
        `Контекст 1H: ${event.hourly_direction || "—"}`,
        "",
        event.reason || "Подтверждения не указаны.",
        "",
        `Время сигнала: ${new Date(event.signal_time).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })}`,
        confirmed ? "" : "⚠️ Предварительный сигнал. Требуется отдельное подтверждение.",
      ].filter(Boolean).join("\n");

      try {
        const telegramResponse = await fetch(
          `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text: message }),
          },
        );
        const result = await telegramResponse.json();
        if (!telegramResponse.ok || !result.ok) {
          throw new Error(JSON.stringify(result));
        }
        await patchEvent(Number(event.id), "sent");
        sent++;
      } catch (error) {
        await patchEvent(Number(event.id), "failed", String(error).slice(0, 1000));
        failed++;
      }
    }

    return json({ ok: true, processed: events.length, sent, waitingForConnection, failed });
  } catch (error) {
    console.error("entry-point-telegram:", error);
    return json({ error: String(error) }, 500);
  }
});
