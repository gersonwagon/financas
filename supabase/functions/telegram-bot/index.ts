// Robô do Telegram para o app de finanças do Gerson.
// Recebe texto ou áudio, transcreve (Groq ou OpenAI), interpreta com o Claude (tool use)
// e grava/consulta no Supabase. Só aceita mensagens do Telegram autorizado (TELEGRAM_ALLOWED_ID).
import { createClient } from "npm:@supabase/supabase-js@2";

const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
// o Telegram só aceita A-Z, a-z, 0-9, "_" e "-": descarta espaços, quebras de linha e símbolos colados por engano
// se a senha colada não servir (curta ou vazia), deriva uma de 64 caracteres do token do robô (que já é secreto)
const TG_SECRET_ENV = (Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 256);
const TG_SECRET = TG_SECRET_ENV.length >= 16 ? TG_SECRET_ENV : Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("webhook:" + TG_TOKEN))),
).map((b) => b.toString(16).padStart(2, "0")).join("");
const GROQ_KEY = Deno.env.get("GROQ_API_KEY");     // opção 1 (grátis)
const OPENAI_KEY = Deno.env.get("OPENAI_API_KEY"); // opção 2 (paga, centavos)
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-haiku-5-5";
const ALLOWED_TG_ID = Number(Deno.env.get("TELEGRAM_ALLOWED_ID")); // único Telegram autorizado
const OWNER_UID = Deno.env.get("APP_OWNER_UID")!;                  // usuário do app dono dos dados
const FN_URL = `${Deno.env.get("SUPABASE_URL")}/functions/v1/telegram-bot`;

function chaveServidor() {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"); if (k.default) return k.default; } catch (_) { /* usa a legada */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}
const sb = createClient(Deno.env.get("SUPABASE_URL")!, chaveServidor(), { auth: { persistSession: false } });

/* ---------------- utilidades ---------------- */
const pad = (n: number) => String(n).padStart(2, "0");
function hojeSP() {
  const d = new Date(Date.now() - 3 * 3600 * 1000); // America/Sao_Paulo (UTC-3)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
const mesDe = (iso: string) => iso.slice(0, 7) + "-01";
function fimMes(mes1: string) { const [y, m] = mes1.split("-").map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${y}-${pad(m)}-${pad(n)}`; }
const brl = (v: number) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

async function tg(metodo: string, corpo: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${metodo}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
  return r.json();
}
const enviar = (chat: number, texto: string, extra: Record<string, unknown> = {}) => tg("sendMessage", { chat_id: chat, text: texto, ...extra });

/* ---------------- dados de apoio ---------------- */
async function base() {
  const [c, f, u] = await Promise.all([
    sb.from("categorias").select("id,nome").eq("user_id", OWNER_UID).eq("ativa", true).order("ordem"),
    sb.from("formas_pagamento").select("id,nome").eq("user_id", OWNER_UID).eq("ativa", true).order("ordem"),
    sb.from("lancamentos").select("forma_id").eq("user_id", OWNER_UID).not("forma_id", "is", null).order("id", { ascending: false }).limit(1),
  ]);
  const cats = c.data ?? [], formas = f.data ?? [];
  const ultimaForma = formas.find((x) => x.id === u.data?.[0]?.forma_id)?.nome ?? formas[0]?.nome;
  return { cats, formas, ultimaForma };
}

/* ---------------- ferramentas que o Claude pode usar ---------------- */
function ferramentas(cats: { nome: string }[], formas: { nome: string }[]) {
  return [
    {
      name: "registrar_gasto",
      description: "Registra um gasto (lançamento) no app. Use quando o Gerson disser que gastou, comprou ou pagou algo que não é uma conta do mês.",
      input_schema: {
        type: "object",
        properties: {
          valor: { type: "number", description: "Valor em reais, ex.: 34.4" },
          categoria: { type: "string", enum: cats.map((c) => c.nome) },
          forma_pagamento: { type: "string", enum: formas.map((f) => f.nome), description: "Se não for dita, use a forma padrão informada no contexto." },
          data: { type: "string", description: "AAAA-MM-DD. 'ontem', 'segunda' etc. devem ser convertidos. Padrão: hoje." },
          obs: { type: "string", description: "Detalhe curto opcional, ex.: 'BK', 'Pajero - cartão mãe'." },
        },
        required: ["valor", "categoria"],
      },
    },
    {
      name: "corrigir_lancamento",
      description: "Corrige um lançamento já feito (use o id que aparece no histórico da conversa).",
      input_schema: {
        type: "object",
        properties: {
          id: { type: "integer" },
          valor: { type: "number" }, categoria: { type: "string", enum: cats.map((c) => c.nome) },
          forma_pagamento: { type: "string", enum: formas.map((f) => f.nome) }, data: { type: "string" }, obs: { type: "string" },
        },
        required: ["id"],
      },
    },
    {
      name: "excluir_lancamento",
      description: "Exclui um lançamento pelo id. Sem id, exclui o último lançamento feito.",
      input_schema: { type: "object", properties: { id: { type: "integer" } } },
    },
    {
      name: "marcar_conta_paga",
      description: "Marca uma conta do mês (condomínio, luz, cartão Bradesco, consórcio...) como paga. Pode atualizar o valor.",
      input_schema: {
        type: "object",
        properties: {
          nome_conta: { type: "string", description: "Nome ou parte do nome da conta, ex.: 'condomínio', 'luz'." },
          valor: { type: "number", description: "Valor pago, se foi dito." },
          mes: { type: "string", description: "AAAA-MM. Padrão: mês atual." },
        },
        required: ["nome_conta"],
      },
    },
    {
      name: "consultar_gastos",
      description: "Totais de gastos de um mês: geral, por categoria (com meta) e por forma de pagamento. Pode filtrar uma categoria e um período de dias.",
      input_schema: {
        type: "object",
        properties: {
          mes: { type: "string", description: "AAAA-MM. Padrão: mês atual." },
          categoria: { type: "string", enum: cats.map((c) => c.nome) },
          ate_dia: { type: "integer", description: "Somar só até este dia do mês (para comparar períodos iguais)." },
        },
      },
    },
    {
      name: "listar_lancamentos",
      description: "Lista lançamentos recentes, opcionalmente de uma categoria ou de uma data.",
      input_schema: { type: "object", properties: { categoria: { type: "string", enum: cats.map((c) => c.nome) }, data: { type: "string" }, limite: { type: "integer" } } },
    },
    {
      name: "listar_contas",
      description: "Lista as contas do mês com valor, vencimento e se estão pagas. Use para 'o que falta pagar', 'quanto deu as contas'.",
      input_schema: { type: "object", properties: { mes: { type: "string", description: "AAAA-MM. Padrão: mês atual." }, apenas_pendentes: { type: "boolean" } } },
    },
  ];
}

type Ctx = { cats: { id: number; nome: string }[]; formas: { id: number; nome: string }[]; ultimaForma?: string; lancados: number[] };

async function executar(nome: string, inp: any, ctx: Ctx): Promise<unknown> {
  const catId = (n?: string) => ctx.cats.find((c) => semAcento(c.nome) === semAcento(n ?? ""))?.id;
  const formaId = (n?: string) => ctx.formas.find((f) => semAcento(f.nome) === semAcento(n ?? ""))?.id;
  const hoje = hojeSP();

  if (nome === "registrar_gasto") {
    const cid = catId(inp.categoria); if (!cid) return { erro: "categoria desconhecida" };
    const fid = formaId(inp.forma_pagamento ?? ctx.ultimaForma) ?? null;
    const { data, error } = await sb.from("lancamentos").insert({
      user_id: OWNER_UID, data: inp.data || hoje, valor: Math.round(Number(inp.valor) * 100) / 100,
      categoria_id: cid, forma_id: fid, obs: inp.obs || null,
    }).select("id").single();
    if (error) return { erro: error.message };
    ctx.lancados.push(data.id);
    // situação da meta da categoria no mês
    const m1 = mesDe(inp.data || hoje);
    const [g, mt] = await Promise.all([
      sb.from("lancamentos").select("valor").eq("user_id", OWNER_UID).eq("categoria_id", cid).gte("data", m1).lte("data", fimMes(m1)),
      sb.from("metas").select("valor").eq("user_id", OWNER_UID).eq("categoria_id", cid).eq("mes", m1).maybeSingle(),
    ]);
    const gasto = (g.data ?? []).reduce((a, x) => a + Number(x.valor), 0);
    return { ok: true, id: data.id, forma_usada: ctx.formas.find((f) => f.id === fid)?.nome ?? "sem forma", forma_foi_assumida: !inp.forma_pagamento, gasto_no_mes_categoria: gasto, meta_categoria: mt.data?.valor ?? null };
  }

  if (nome === "corrigir_lancamento") {
    const up: Record<string, unknown> = {};
    if (inp.valor != null) up.valor = Math.round(Number(inp.valor) * 100) / 100;
    if (inp.categoria) up.categoria_id = catId(inp.categoria);
    if (inp.forma_pagamento) up.forma_id = formaId(inp.forma_pagamento);
    if (inp.data) up.data = inp.data;
    if (inp.obs != null) up.obs = inp.obs || null;
    const { data, error } = await sb.from("lancamentos").update(up).eq("user_id", OWNER_UID).eq("id", inp.id).select("id,valor,data").maybeSingle();
    if (error || !data) return { erro: error?.message ?? "lançamento não encontrado" };
    return { ok: true, ...data };
  }

  if (nome === "excluir_lancamento") {
    let id = inp.id;
    if (!id) { const { data } = await sb.from("lancamentos").select("id").eq("user_id", OWNER_UID).order("id", { ascending: false }).limit(1); id = data?.[0]?.id; }
    const { data: l } = await sb.from("lancamentos").select("id,valor,data,categoria_id").eq("user_id", OWNER_UID).eq("id", id).maybeSingle();
    if (!l) return { erro: "lançamento não encontrado" };
    await sb.from("lancamentos").delete().eq("user_id", OWNER_UID).eq("id", id);
    return { ok: true, excluido: { ...l, categoria: ctx.cats.find((c) => c.id === l.categoria_id)?.nome } };
  }

  if (nome === "marcar_conta_paga") {
    const m1 = inp.mes ? `${inp.mes}-01` : mesDe(hoje);
    const { data: contas } = await sb.from("contas_mes").select("id,nome,valor,pago,dia_vencimento").eq("user_id", OWNER_UID).eq("mes", m1);
    const alvo = semAcento(inp.nome_conta);
    const achadas = (contas ?? []).filter((c) => semAcento(c.nome).includes(alvo) || alvo.includes(semAcento(c.nome)));
    if (!achadas.length) return { erro: "nenhuma conta com esse nome neste mês", contas_do_mes: (contas ?? []).map((c) => c.nome) };
    const pendentes = achadas.filter((c) => !c.pago);
    const escolhidas = pendentes.length ? pendentes : achadas;
    if (escolhidas.length > 1) return { ambiguo: true, opcoes: escolhidas.map((c) => ({ nome: c.nome, valor: c.valor, pago: c.pago })) };
    const c = escolhidas[0];
    const up: Record<string, unknown> = { pago: true };
    if (inp.valor != null) up.valor = Math.round(Number(inp.valor) * 100) / 100;
    await sb.from("contas_mes").update(up).eq("user_id", OWNER_UID).eq("id", c.id);
    return { ok: true, conta: c.nome, valor: up.valor ?? c.valor, ja_estava_paga: c.pago };
  }

  if (nome === "consultar_gastos") {
    const m1 = inp.mes ? `${inp.mes}-01` : mesDe(hoje);
    let fim = fimMes(m1);
    if (inp.ate_dia) fim = `${m1.slice(0, 8)}${pad(Math.min(inp.ate_dia, Number(fim.slice(8))))}`;
    let q = sb.from("lancamentos").select("valor,categoria_id,forma_id").eq("user_id", OWNER_UID).gte("data", m1).lte("data", fim).limit(5000);
    const cid = inp.categoria ? catId(inp.categoria) : undefined;
    if (cid) q = q.eq("categoria_id", cid);
    const [{ data: L }, { data: M }] = await Promise.all([q, sb.from("metas").select("categoria_id,valor").eq("user_id", OWNER_UID).eq("mes", m1)]);
    const porCat: Record<string, { gasto: number; meta: number | null }> = {};
    const porForma: Record<string, number> = {};
    let total = 0;
    for (const x of L ?? []) {
      total += Number(x.valor);
      const cn = ctx.cats.find((c) => c.id === x.categoria_id)?.nome ?? "?";
      porCat[cn] = porCat[cn] ?? { gasto: 0, meta: null }; porCat[cn].gasto += Number(x.valor);
      const fn = ctx.formas.find((f) => f.id === x.forma_id)?.nome ?? "sem forma"; porForma[fn] = (porForma[fn] ?? 0) + Number(x.valor);
    }
    for (const m of M ?? []) { const cn = ctx.cats.find((c) => c.id === m.categoria_id)?.nome ?? "?"; if (cid && m.categoria_id !== cid) continue; porCat[cn] = porCat[cn] ?? { gasto: 0, meta: null }; porCat[cn].meta = Number(m.valor); }
    const metaTotal = (M ?? []).filter((m) => !cid || m.categoria_id === cid).reduce((a, m) => a + Number(m.valor), 0);
    return { periodo: `${m1} a ${fim}`, total, meta_total: metaTotal || null, por_categoria: porCat, por_forma: porForma, lancamentos: (L ?? []).length };
  }

  if (nome === "listar_lancamentos") {
    let q = sb.from("lancamentos").select("id,data,valor,categoria_id,forma_id,obs").eq("user_id", OWNER_UID).order("data", { ascending: false }).order("id", { ascending: false }).limit(Math.min(inp.limite ?? 10, 30));
    if (inp.categoria) q = q.eq("categoria_id", catId(inp.categoria));
    if (inp.data) q = q.eq("data", inp.data);
    const { data } = await q;
    return (data ?? []).map((l) => ({ id: l.id, data: l.data, valor: l.valor, categoria: ctx.cats.find((c) => c.id === l.categoria_id)?.nome, forma: ctx.formas.find((f) => f.id === l.forma_id)?.nome, obs: l.obs }));
  }

  if (nome === "listar_contas") {
    const m1 = inp.mes ? `${inp.mes}-01` : mesDe(hoje);
    let q = sb.from("contas_mes").select("nome,grupo,valor,pago,dia_vencimento").eq("user_id", OWNER_UID).eq("mes", m1).order("ordem");
    if (inp.apenas_pendentes) q = q.eq("pago", false);
    const [{ data }, { data: mes }] = await Promise.all([q, sb.from("meses").select("renda").eq("user_id", OWNER_UID).eq("mes", m1).maybeSingle()]);
    return { mes: m1, renda: mes?.renda ?? null, contas: data ?? [] };
  }
  return { erro: "ferramenta desconhecida" };
}

/* ---------------- memória curta da conversa ---------------- */
async function historico() {
  // cada mensagem leva data e hora, para o robô saber o que foi hoje e o que foi em outro dia
  // só as últimas 24 h: assunto antigo não volta à conversa
  const desde = new Date(Date.now() - 24 * 3600e3).toISOString();
  const { data } = await sb.from("telegram_mensagens").select("papel,texto,criado_em").gte("criado_em", desde).order("id", { ascending: false }).limit(12);
  const quando = (iso: string) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const msgs = (data ?? []).reverse().map((m) => ({ role: m.papel, content: `[${quando(m.criado_em)}] ${m.texto}` }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}
async function lembrar(papel: "user" | "assistant", texto: string) {
  await sb.from("telegram_mensagens").insert({ papel, texto });
}

/* ---------------- Claude ---------------- */
async function claude(texto: string): Promise<{ resposta: string; lancados: number[] }> {
  const { cats, formas, ultimaForma } = await base();
  const ctx: Ctx = { cats, formas, ultimaForma, lancados: [] };
  const hoje = hojeSP();
  const sistema = `Você é o assistente financeiro pessoal do Gerson, no Telegram. Responda em português do Brasil, curto e direto (estilo mensagem de celular, sem markdown pesado; pode usar • para listas).
Hoje é ${hoje} (fuso de São Paulo). Moeda: reais.
Categorias de gasto: ${cats.map((c) => c.nome).join(", ")}.
Formas de pagamento: ${formas.map((f) => f.nome).join(", ")}. Forma padrão quando não for dita: ${ultimaForma}.
Regras:
- "Gastei/comprei/paguei X em Y" → registrar_gasto. Valores falados como "34 e 40" = 34,40. Escolha a categoria mais adequada; se nada encaixar, use Demais e coloque o detalhe em obs.
- Pagamento de uma CONTA do mês (condomínio, luz, internet, gás, cartão, consórcio, seguro, faxina, carro, ap CEF...) → marcar_conta_paga, não registrar_gasto.
- Vários gastos numa mesma mensagem → uma chamada por gasto.
- Correções ("não, foi no Nubank", "era 45") → corrigir_lancamento com o id do lançamento citado no histórico.
- Perguntas sobre gastos, metas e contas → use as ferramentas de consulta e responda com os números.
- Depois de registrar, confirme em uma linha: valor · categoria · forma (e data se não for hoje). Se a forma foi assumida, diga "(forma padrão)". Se a categoria passou da meta, avise em poucas palavras.
- Nunca invente números: só os que vierem das ferramentas. Antes de dizer totais, se algo existe ou foi apagado, consulte.
- O histórico mostra [dia/mês hora] de cada mensagem. Um lançamento de outro dia NÃO é o mesmo gasto de hoje: gastos repetidos em dias diferentes (almoço todo dia) são normais. Só pergunte se é duplicado quando for o mesmo valor e categoria no MESMO dia, com poucos minutos de diferença.
- Pergunta não é pedido de mudança. "Esse foi de ontem, certo?" pede uma resposta, não uma correção: consulte e responda. Só altere ou apague com pedido claro.
- Altere apenas o lançamento que o Gerson citou. Nunca "aproveite" para corrigir outros por conta própria; se notar algo estranho, pergunte.
- Se não estiver claro a qual lançamento ele se refere, pergunte citando as opções (valor · categoria · data) antes de mexer.
- Para registrar o gasto de hoje, use sempre registrar_gasto; não mude a data de um lançamento antigo para "reaproveitá-lo".
- Ao corrigir, diga o antes e o depois em uma linha.
- Não comece a resposta com [data hora]; isso é só do histórico.
- Não retome assuntos antigos nem peça desculpas por conversas passadas sem o Gerson perguntar.`;
  const msgs: any[] = [...(await historico()), { role: "user", content: texto }];
  const tools = ferramentas(cats, formas);
  for (let i = 0; i < 6; i++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 800, system: sistema, tools, messages: msgs }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`Claude: ${j?.error?.message ?? r.status}`);
    msgs.push({ role: "assistant", content: j.content });
    const usos = (j.content ?? []).filter((b: any) => b.type === "tool_use");
    if (!usos.length || j.stop_reason !== "tool_use") {
      const resposta = (j.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim() || "Feito.";
      return { resposta, lancados: ctx.lancados };
    }
    const resultados = [];
    for (const u of usos) resultados.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(await executar(u.name, u.input, ctx)) });
    msgs.push({ role: "user", content: resultados });
  }
  return { resposta: "Não consegui concluir. Pode repetir de outro jeito?", lancados: ctx.lancados };
}

/* ---------------- transcrição (Groq ou OpenAI) ---------------- */
async function transcrever(fileId: string): Promise<string> {
  const f = await tg("getFile", { file_id: fileId });
  const caminho = f?.result?.file_path; if (!caminho) throw new Error("Não consegui baixar o áudio");
  const audio = await (await fetch(`https://api.telegram.org/file/bot${TG_TOKEN}/${caminho}`)).arrayBuffer();
  const dica = "Gastos pessoais: almoço, gasolina, mercado, padaria, Lanche G, Pratos Casal, BNI, farmácia, Cred Brad, Cred Nu, Pix, Caju, condomínio, reais.";
  // Groq se houver chave; senão OpenAI (tenta modelos do mais novo ao mais antigo)
  const tentativas = GROQ_KEY
    ? [{ url: "https://api.groq.com/openai/v1/audio/transcriptions", chave: GROQ_KEY, modelo: "whisper-large-v3" }]
    : ["gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1"].map((modelo) => ({ url: "https://api.openai.com/v1/audio/transcriptions", chave: OPENAI_KEY, modelo }));
  if (!tentativas[0].chave) throw new Error("Falta a chave de transcrição (GROQ_API_KEY ou OPENAI_API_KEY)");
  let ultimoErro = "";
  for (const t of tentativas) {
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/ogg" }), "audio.ogg");
    form.append("model", t.modelo);
    form.append("language", "pt");
    form.append("prompt", dica);
    const r = await fetch(t.url, { method: "POST", headers: { Authorization: `Bearer ${t.chave}` }, body: form });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return String(j.text ?? "").trim();
    ultimoErro = j?.error?.message ?? String(r.status);
    if (r.status === 401 || r.status === 429) break; // chave inválida ou sem crédito: não adianta trocar de modelo
  }
  throw new Error(`Transcrição: ${ultimoErro}`);
}

/* ---------------- tratamento de cada atualização ---------------- */
async function tratar(update: any) {
  // botão "Desfazer"
  if (update.callback_query) {
    const cq = update.callback_query;
    if (cq.from?.id !== ALLOWED_TG_ID) return;
    const [acao, id] = String(cq.data ?? "").split(":");
    if (acao === "desfazer" && id) {
      const { data: l } = await sb.from("lancamentos").select("id").eq("user_id", OWNER_UID).eq("id", Number(id)).maybeSingle();
      if (l) await sb.from("lancamentos").delete().eq("user_id", OWNER_UID).eq("id", Number(id));
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: l ? "Lançamento desfeito" : "Já tinha sido removido" });
      await tg("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
      if (l) await enviar(cq.message.chat.id, "↩️ Desfeito.");
      await lembrar("assistant", `(lançamento id ${id} foi desfeito pelo botão)`);
    }
    return;
  }
  const msg = update.message; if (!msg) return;
  const chat = msg.chat.id;
  if (msg.from?.id !== ALLOWED_TG_ID) return; // ignora qualquer outra pessoa, sem responder

  let texto = msg.text ?? msg.caption ?? "";
  if (texto === "/start") { await enviar(chat, "Oi, Gerson! Me mande por texto ou áudio o que gastou ou pagou, ou pergunte sobre seus gastos.\nEx.: “gastei 34 e 40 no almoço no Bradesco” · “paguei o condomínio, 285” · “quanto gastei de Lanche G esse mês?”"); return; }
  await tg("sendChatAction", { chat_id: chat, action: "typing" });
  try {
    const audio = msg.voice ?? msg.audio;
    if (audio) {
      texto = await transcrever(audio.file_id);
      if (!texto) { await enviar(chat, "Não entendi o áudio. Pode repetir?"); return; }
    }
    if (!texto) { await enviar(chat, "Por enquanto entendo texto e áudio."); return; }
    const r0 = await claude(texto);
    const resposta = r0.resposta.replace(/^\s*\[\d{2}\/\d{2}[^\]]*\]\s*/, "");
    const lancados = r0.lancados;
    const prefixo = audio ? `🎙️ “${texto}”\n\n` : "";
    const botoes = lancados.length ? { reply_markup: { inline_keyboard: [lancados.map((id, i) => ({ text: lancados.length > 1 ? `Desfazer ${i + 1}` : "Desfazer", callback_data: `desfazer:${id}` }))] } } : {};
    await enviar(chat, prefixo + resposta, botoes);
    await lembrar("user", texto);
    await lembrar("assistant", resposta + (lancados.length ? `\n[ids dos lançamentos: ${lancados.join(", ")}]` : ""));
  } catch (e) {
    console.error(e);
    await enviar(chat, `⚠️ Não consegui processar agora: ${(e as Error).message}`);
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  // Liga o robô a esta função (pode ser chamado de novo sem problema: só reaponta o webhook)
  if (req.method === "GET" && url.searchParams.get("configurar") === "1") {
    if (TG_SECRET.length < 16) return new Response(JSON.stringify({ webhook: "TELEGRAM_WEBHOOK_SECRET curta demais (mínimo 16 letras/números)" }), { headers: { "content-type": "application/json" } });
    const r = await tg("setWebhook", { url: FN_URL, secret_token: TG_SECRET, allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
    await tg("setMyCommands", { commands: [{ command: "start", description: "Como usar" }] });
    return new Response(JSON.stringify({ webhook: r.ok ? "configurado" : r.description }), { headers: { "content-type": "application/json" } });
  }
  if (req.method !== "POST" || TG_SECRET.length < 16 || req.headers.get("x-telegram-bot-api-secret-token") !== TG_SECRET) {
    return new Response("não autorizado", { status: 401 });
  }
  const update = await req.json();
  // responde ao Telegram na hora e processa em segundo plano
  // @ts-ignore EdgeRuntime existe no Supabase
  EdgeRuntime.waitUntil(tratar(update));
  return new Response("ok");
});
