// LINEAGE W Botam push worker permanently retired.
// Keep the queue consumer only to acknowledge and drain any old queued messages.
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, mode: "PUSH_REMOVED", actual_push_sent: false });
    }
    if (request.method === "POST" && url.pathname === "/schedule-cut") {
      return json({ ok: false, mode: "PUSH_REMOVED", scheduled: 0, reason: "Push notifications have been removed." }, 410);
    }
    return json({ error: "Not found" }, 404);
  },
  async queue(batch) {
    for (const message of batch.messages) message.ack();
  }
};

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400"
  };
}
function json(value, status = 200) {
  return new Response(JSON.stringify(value, null, 2), {
    status,
    headers: { ...corsHeaders(), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
