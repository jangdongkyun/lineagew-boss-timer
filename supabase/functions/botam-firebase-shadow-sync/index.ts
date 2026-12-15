Deno.serve((_req: Request) => {
  return new Response(JSON.stringify({
    ok: false,
    retired: true,
    error: "Firebase-to-Supabase mirroring is retired. Supabase is now the primary data source."
  }), {
    status: 410,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS"
    }
  });
});
