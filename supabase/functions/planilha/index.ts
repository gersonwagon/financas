// Entrega os dados do app para a planilha do Google (Apps Script), uma vez por dia.
// Sem senha guardada: o Apps Script manda um token de identidade do Google, que é
// conferido no próprio Google; só o e-mail autorizado (app_config) é aceito.
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
function chaveServidor() {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); if (k.default) return k.default; } catch (_) { /* usa a legada */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, chaveServidor(), { auth: { persistSession: false } });
  // e-mail autorizado: variável PLANILHA_EMAIL ou, se não houver, a tabela protegida app_config
  let permitido = (Deno.env.get("PLANILHA_EMAIL") ?? "").trim().toLowerCase();
  if (!permitido) { const { data } = await sb.from("app_config").select("valor").eq("chave", "planilha_email").maybeSingle(); permitido = (data?.valor ?? "").trim().toLowerCase(); }
  const dono = Deno.env.get("APP_OWNER_UID") ?? "";
  if (!permitido || !dono) return json({ erro: "função não configurada" }, 500);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ erro: "sem token" }, 401);
  const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token));
  const info = r.ok ? await r.json() : null;
  if (!info || String(info.email).toLowerCase() !== permitido || String(info.email_verified) !== "true" || !/accounts\.google\.com$/.test(info.iss ?? "")) {
    return json({ erro: "não autorizado" }, 403);
  }

  const tudo = async (tabela: string, cols: string, ordem: string[]) => {
    const linhas: any[] = [];
    for (let de = 0; ; de += 1000) {
      let q = sb.from(tabela).select(cols).eq("user_id", dono);
      for (const o of ordem) q = q.order(o);
      const { data, error } = await q.range(de, de + 999);
      if (error) throw error;
      linhas.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return linhas;
  };
  try {
    const [cats, formas, lanc, contas, rendas, metas] = await Promise.all([
      tudo("categorias", "id,nome", ["id"]),
      tudo("formas_pagamento", "id,nome", ["id"]),
      tudo("lancamentos", "id,data,valor,categoria_id,forma_id,obs,parc_n,parc_total,compra_id,criado_em", ["data", "id"]),
      tudo("contas_mes", "mes,grupo,nome,dia_vencimento,valor,pago,meio,ordem", ["mes", "ordem"]),
      tudo("rendas", "mes,descricao,valor,fixa,ordem", ["mes", "ordem"]),
      tudo("metas", "mes,categoria_id,valor", ["mes"]),
    ]);
    const nomeCat = new Map(cats.map((c) => [c.id, c.nome]));
    const nomeForma = new Map(formas.map((f) => [f.id, f.nome]));
    const GRUPO: Record<string, string> = { fixa: "Fixa", variavel: "Variável", investimento: "Investimento", extra: "Extra" };
    const mes = (d: string) => d.slice(0, 7);

    const lancamentos = lanc.map((l) => [l.data, mes(l.data), nomeCat.get(l.categoria_id) ?? "", nomeForma.get(l.forma_id) ?? "", Number(l.valor), l.obs ?? "", l.parc_total ? `${l.parc_n}/${l.parc_total}` : "", l.compra_id ? "Mercado (lista)" : ""]);
    const contasRows = contas.map((c) => [mes(c.mes), GRUPO[c.grupo] ?? c.grupo, c.nome, c.dia_vencimento ?? "", Number(c.valor), c.pago ? "Sim" : "Não", c.meio ?? ""]);
    const rendasRows = rendas.map((x) => [mes(x.mes), x.descricao, Number(x.valor), x.fixa ? "Todo mês" : "Só no mês"]);

    // resumo por mês e categoria: gasto × meta
    const chave = (m: string, c: string) => m + "|" + c;
    const gasto = new Map<string, number>(); const meta = new Map<string, number>();
    for (const l of lanc) { const k = chave(mes(l.data), nomeCat.get(l.categoria_id) ?? "?"); gasto.set(k, (gasto.get(k) ?? 0) + Number(l.valor)); }
    for (const m of metas) { const k = chave(mes(m.mes), nomeCat.get(m.categoria_id) ?? "?"); meta.set(k, Number(m.valor)); }
    const ks = [...new Set([...gasto.keys(), ...meta.keys()])].sort();
    const resumo = ks.map((k) => { const [m, c] = k.split("|"); const g = Math.round((gasto.get(k) ?? 0) * 100) / 100; const mt = meta.get(k) ?? ""; return [m, c, g, mt, mt === "" ? "" : Math.round((Number(mt) - g) * 100) / 100]; });

    // DRE por mês: renda, contas fixas+variáveis, investimentos, extra, saldo, gastos do dia a dia
    const meses = [...new Set([...contas.map((c) => mes(c.mes)), ...rendas.map((x) => mes(x.mes)), ...lanc.map((l) => mes(l.data))])].sort();
    const soma = (arr: any[], f: (x: any) => boolean, v: (x: any) => number) => Math.round(arr.filter(f).reduce((a, x) => a + v(x), 0) * 100) / 100;
    const dre = meses.map((m) => {
      const renda = soma(rendas, (x) => mes(x.mes) === m, (x) => Number(x.valor));
      const fv = soma(contas, (c) => mes(c.mes) === m && (c.grupo === "fixa" || c.grupo === "variavel"), (c) => Number(c.valor));
      const inv = soma(contas, (c) => mes(c.mes) === m && c.grupo === "investimento", (c) => Number(c.valor));
      const ext = soma(contas, (c) => mes(c.mes) === m && c.grupo === "extra", (c) => Number(c.valor));
      const gd = soma(lanc, (l) => mes(l.data) === m, (l) => Number(l.valor));
      return [m, renda, fv, inv, ext, Math.round((renda - fv - inv - ext) * 100) / 100, gd];
    });

    return json({
      atualizado: new Date().toISOString(),
      abas: {
        "Lançamentos": { cab: ["Data", "Mês", "Categoria", "Pagamento", "Valor", "Observação", "Parcela", "Origem"], linhas: lancamentos },
        "Contas": { cab: ["Mês", "Grupo", "Conta", "Dia", "Valor", "Pago", "Meio"], linhas: contasRows },
        "Rendas": { cab: ["Mês", "Fonte", "Valor", "Repetição"], linhas: rendasRows },
        "Metas x gasto": { cab: ["Mês", "Categoria", "Gasto", "Meta", "Sobra (meta − gasto)"], linhas: resumo },
        "DRE": { cab: ["Mês", "Renda", "Contas fixas + variáveis", "Investimentos", "Extra", "Saldo", "Gastos do dia a dia"], linhas: dre },
      },
    });
  } catch (e) {
    console.error(e);
    return json({ erro: "falha ao ler os dados" }, 500);
  }
});
