// Edge Function: intervals-saude
// Chamada pelo app (usuário logado). A chave de API do Intervals.icu
// é lida AQUI, no servidor (tabela usuarios) — nunca volta para o navegador.
//
// Ações (POST JSON):
//   { acao: "descobrir" }                 → devolve só os NOMES e TIPOS dos campos
//                                            que o Intervals mandou (pra conferir
//                                            o esquema real antes de confiar nele)
//   { acao: "sincronizar", dias: 30|90|180 } → busca wellness + atividades e grava
//                                            o cache (saude_wellness/atividades)
//
// Nada é preenchido ou interpolado: o que vier é gravado como veio (jsonb).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const BASE = "https://intervals.icu/api/v1/athlete";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function ymd(d: Date) {
  return d.toISOString().slice(0, 10);
}

function tipoDe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Não autenticado" }, 401);

    const supabaseAnon = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: userData, error: userErr } = await supabaseAnon.auth.getUser();
    if (userErr || !userData?.user) return json({ error: "Sessão inválida" }, 401);
    const uid = userData.user.id;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: perfil } = await supabase
      .from("usuarios")
      .select("intervals_athlete_id, intervals_api_key")
      .eq("id", uid)
      .single();
    if (!perfil?.intervals_athlete_id || !perfil?.intervals_api_key) {
      return json({ error: "Intervals.icu não conectado (conecte na aba Treino)" }, 400);
    }
    const athlete = encodeURIComponent(perfil.intervals_athlete_id);
    const auth = "Basic " + btoa("API_KEY:" + perfil.intervals_api_key);

    async function icu(path: string) {
      const r = await fetch(`${BASE}/${athlete}/${path}`, { headers: { Authorization: auth } });
      if (!r.ok) throw new Error(`Intervals respondeu ${r.status} em ${path.split("?")[0]}`);
      return await r.json();
    }

    const body = await req.json().catch(() => ({}));
    const acao = body?.acao;
    const hoje = new Date();

    // ---------- descobrir: só nomes e tipos, sem valores ----------
    if (acao === "descobrir") {
      const ini = ymd(new Date(hoje.getTime() - 30 * 86400000));
      const fim = ymd(hoje);
      const w = await icu(`wellness?oldest=${ini}&newest=${fim}`);
      const a = await icu(`activities?oldest=${ini}&newest=${fim}`);
      const chavesW: Record<string, string> = {};
      let comDado = 0;
      for (const linha of (Array.isArray(w) ? w : [])) {
        for (const [k, v] of Object.entries(linha ?? {})) {
          if (v !== null && v !== undefined) {
            chavesW[k] = tipoDe(v);
            comDado++;
          }
        }
      }
      const chavesA: Record<string, string> = {};
      for (const linha of (Array.isArray(a) ? a : [])) {
        for (const [k, v] of Object.entries(linha ?? {})) {
          if (v !== null && v !== undefined) chavesA[k] = tipoDe(v);
        }
      }
      // forma de icu_zone_times (só a estrutura, sem os números)
      const comZonas = (Array.isArray(a) ? a : []).find((x: any) => Array.isArray(x?.icu_zone_times));
      const formaZonas = comZonas
        ? { exemplo_item: typeof comZonas.icu_zone_times[0], chaves_item: typeof comZonas.icu_zone_times[0] === "object" && comZonas.icu_zone_times[0] ? Object.keys(comZonas.icu_zone_times[0]) : null, tamanho: comZonas.icu_zone_times.length }
        : null;
      return json({
        janela: { de: ini, ate: fim },
        wellness: { linhas: Array.isArray(w) ? w.length : null, campos_preenchidos: chavesW },
        atividades: { linhas: Array.isArray(a) ? a.length : null, campos_preenchidos: chavesA },
        forma_icu_zone_times: formaZonas,
      });
    }

    // ---------- sincronizar ----------
    if (acao === "sincronizar") {
      const dias = [30, 90, 180].includes(body?.dias) ? body.dias : 180;
      const ini = ymd(new Date(hoje.getTime() - dias * 86400000));
      const fim = ymd(hoje);

      const w = await icu(`wellness?oldest=${ini}&newest=${fim}`);
      const a = await icu(`activities?oldest=${ini}&newest=${fim}`);

      // O dia da linha de wellness vem do próprio registro (id ou date).
      // Se o Intervals usar outro nome, a linha é descartada (não inventamos data).
      const linhasW: any[] = [];
      let semDia = 0;
      for (const r of (Array.isArray(w) ? w : [])) {
        const dia = String(r?.id ?? r?.date ?? "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) { semDia++; continue; }
        linhasW.push({ usuario_id: uid, dia, dados: r, atualizado_em: new Date().toISOString() });
      }
      const linhasA: any[] = [];
      let ativSemDia = 0;
      for (const r of (Array.isArray(a) ? a : [])) {
        const dia = String(r?.start_date_local ?? "").slice(0, 10);
        const id = r?.id;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || id === undefined || id === null) { ativSemDia++; continue; }
        linhasA.push({ usuario_id: uid, id_ext: String(id), dia, dados: r, atualizado_em: new Date().toISOString() });
      }

      if (linhasW.length) {
        const { error } = await supabase.from("saude_wellness").upsert(linhasW, { onConflict: "usuario_id,dia" });
        if (error) throw new Error("Falha ao gravar wellness: " + error.message);
      }
      if (linhasA.length) {
        const { error } = await supabase.from("saude_atividades").upsert(linhasA, { onConflict: "usuario_id,id_ext" });
        if (error) throw new Error("Falha ao gravar atividades: " + error.message);
      }
      await supabase.from("saude_sync").upsert(
        { usuario_id: uid, ultimo_sync: new Date().toISOString(), janela_dias: dias },
        { onConflict: "usuario_id" },
      );

      return json({
        ok: true,
        janela: { de: ini, ate: fim },
        wellness: linhasW.length,
        atividades: linhasA.length,
        descartadas: { wellness_sem_dia: semDia, atividades_sem_dia_ou_id: ativSemDia },
      });
    }

    return json({ error: "Ação desconhecida" }, 400);
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
