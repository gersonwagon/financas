// Lê uma NFC-e pelo link do QR code (site da Secretaria da Fazenda) e devolve total, data e itens.
// Chamada pelo app com o login do usuário (Verify JWT ligado). Só acessa sites .gov.br.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "content-type": "application/json" } });

const num = (s: string) => Number(String(s).replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".")) || 0;
const qtdNum = (s: string) => { const t = String(s).replace(/[^\d,.]/g, ""); return t.includes(",") ? num(t) : Number(t) || 0; };
const texto = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();

function itensDe(html: string) {
  const itens: { descricao: string; quantidade: number; unidade: string; valor: number }[] = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cels = (tr.match(/<td[\s\S]*?<\/td>/gi) ?? []).map(texto).filter(Boolean);
    if (cels.length < 2) continue;
    const linha = cels.join(" | ");
    // valor do item: "Vl. Total" / "Valor total R$" ou a última quantia da linha
    const mValor = linha.match(/(?:Vl\.?\s*Total|Valor\s*total)[^0-9]*([\d.]*\d,\d{2})/i);
    const quantias = linha.match(/\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)/g) ?? [];
    const valor = mValor ? num(mValor[1]) : quantias.length ? num(quantias[quantias.length - 1]) : 0;
    if (!valor) continue;
    const celDesc = cels.find((c) => /[A-Za-zÀ-ú]{3}/.test(c) && !/^(Qtde?|UN:|Vl\.|Valor)/i.test(c)) ?? "";
    const desc = celDesc.replace(/\(\s*C[óo]digo:?[^)]*\)/i, "").replace(/^\d+\s+(?=\D)/, "").trim();
    if (!desc || /^(valor|total|qtd|forma|desconto|tributos)/i.test(desc) || /^[\d.,\s]+$/.test(desc)) continue;
    const mQ = linha.match(/Qtde?\.?(?:\s*total\s*de\s*[íi]tens)?:?\s*([\d.,]+)/i);
    const mU = linha.match(/UN:?\s*([A-Za-z]{1,4})/);
    let quantidade = mQ ? qtdNum(mQ[1]) : 0;
    if (!quantidade && cels.length >= 4) quantidade = qtdNum(cels[cels.length >= 6 ? 2 : 1]);
    itens.push({ descricao: desc.slice(0, 120), quantidade: quantidade || 1, unidade: mU ? mU[1].toUpperCase() : "", valor });
  }
  return itens;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "use POST" }, 405);
  // só usuários logados no app
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  let chave = "";
  try { chave = Object.values(JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"))[0] as string ?? ""; } catch (_) { /* */ }
  if (!chave) chave = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const quem = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { authorization: `Bearer ${token}`, apikey: chave } });
  if (!token || !quem.ok) return json({ erro: "Entre no app de novo para ler a nota" }, 401);
  let url: URL;
  try { url = new URL(String((await req.json()).url ?? "").trim()); } catch (_) { return json({ erro: "QR code não é um link de nota fiscal" }, 400); }
  if (url.protocol !== "https:" && url.protocol !== "http:") return json({ erro: "link inválido" }, 400);
  if (!/(^|\.)fazenda\.[a-z]{2}\.gov\.br$|(^|\.)sefaz\.[a-z]{2}\.gov\.br$|(^|\.)[a-z]{2}\.gov\.br$/.test(url.hostname)) return json({ erro: "Esse QR code não é de uma nota fiscal (NFC-e)" }, 400);
  url.protocol = "https:";
  let html = "";
  try {
    const r = await fetch(url.toString(), { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", "accept-language": "pt-BR,pt;q=0.9" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
    html = await r.text();
    if (!r.ok) return json({ erro: `O site da Fazenda respondeu ${r.status}. Tente de novo em instantes.` }, 502);
  } catch (e) {
    return json({ erro: "Não consegui acessar o site da Fazenda agora", detalhe: String(e) }, 502);
  }
  const t = texto(html);
  const itens = itensDe(html);
  const mTot = t.match(/Valor\s*a\s*pagar\s*R?\$?:?\s*([\d.]*\d,\d{2})/i) ?? t.match(/Valor\s*total[^0-9]{0,30}([\d.]*\d,\d{2})/i);
  const total = mTot ? num(mTot[1]) : itens.reduce((a, i) => a + i.valor, 0);
  const mData = t.match(/(\d{2})\/(\d{2})\/(\d{4})\s+\d{2}:\d{2}/);
  const mChave = (url.searchParams.get("p") ?? t).replace(/\s/g, "").match(/\d{44}/);
  const mEmit = html.match(/<(?:th|td|div|span|h4)[^>]*>\s*<b>([^<]{3,80})<\/b>/i) ?? t.match(/^(.{3,80}?)\s+CNPJ/i);
  if (!itens.length && !mTot) {
    console.log("nfce sem leitura", url.hostname, html.length, t.slice(0, 800));
    return json({ erro: "Abri a nota, mas não consegui ler os itens", amostra: t.slice(0, 400) }, 422);
  }
  return json({
    total: Math.round(total * 100) / 100,
    data: mData ? `${mData[3]}-${mData[2]}-${mData[1]}` : null,
    chave: mChave ? mChave[0] : null,
    emitente: mEmit ? texto(mEmit[1]).slice(0, 80) : null,
    itens,
  });
});
