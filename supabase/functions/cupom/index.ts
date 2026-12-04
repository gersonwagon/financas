// Lê a foto de um cupom fiscal com o Claude e devolve mercado, data, total e itens.
// Chamada pelo app com o login do usuário (o login é conferido aqui no código).
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "content-type": "application/json" } });
const MODELO = Deno.env.get("CUPOM_MODEL") ?? "claude-sonnet-5-5";

const FERRAMENTA = {
  name: "registrar_cupom",
  description: "Registra os dados lidos do cupom fiscal.",
  input_schema: {
    type: "object",
    properties: {
      legivel: { type: "boolean", description: "false se a foto não for um cupom ou estiver ilegível" },
      mercado: { type: "string", description: "nome fantasia do estabelecimento, curto (ex.: Bahamas, Bretas)" },
      data: { type: "string", description: "data da compra AAAA-MM-DD, se aparecer" },
      total: { type: "number", description: "valor total pago (Valor a pagar), já com descontos" },
      desconto: { type: "number", description: "desconto total do cupom, se houver" },
      itens: {
        type: "array",
        items: {
          type: "object",
          properties: {
            descricao: { type: "string", description: "nome do produto como impresso, sem código" },
            quantidade: { type: "number" },
            unidade: { type: "string", description: "UN, KG, L..." },
            valor_unit: { type: "number" },
            valor: { type: "number", description: "valor total do item (quantidade x unitário, menos desconto do item)" },
          },
          required: ["descricao", "valor"],
        },
      },
    },
    required: ["legivel", "itens"],
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "use POST" }, 405);
  // só usuários logados no app
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  let chave = "";
  try { chave = Object.values(JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"))[0] as string ?? ""; } catch (_) { /* */ }
  if (!chave) chave = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const quem = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { authorization: `Bearer ${token}`, apikey: chave } });
  if (!token || !quem.ok) return json({ erro: "Entre no app de novo para ler o cupom" }, 401);

  let imagem = "", tipo = "image/jpeg";
  try { const b = await req.json(); imagem = String(b.imagem ?? ""); tipo = String(b.tipo ?? tipo); } catch (_) { /* */ }
  imagem = imagem.replace(/^data:[^;]+;base64,/, "");
  if (imagem.length < 1000) return json({ erro: "Foto não recebida" }, 400);
  if (imagem.length > 6_000_000) return json({ erro: "Foto grande demais" }, 413);

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": Deno.env.get("ANTHROPIC_API_KEY") ?? "", "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODELO, max_tokens: 4000,
      tools: [FERRAMENTA], tool_choice: { type: "tool", name: "registrar_cupom" },
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: tipo, data: imagem } },
        { type: "text", text: "Esta é a foto de um cupom fiscal de compra no Brasil (NFC-e). Leia todos os itens, na ordem, com quantidade e valor de cada um, o total pago e a data. Valores em reais, use ponto como separador decimal no JSON. Não invente: se algo estiver ilegível, deixe de fora. Se a soma dos itens não bater com o total por causa de descontos, informe o desconto." },
      ] }],
    }),
  });
  if (!r.ok) { const t = await r.text(); console.error("claude", r.status, t.slice(0, 500)); return json({ erro: "A leitura falhou agora. Tente de novo." }, 502); }
  const resp = await r.json();
  const uso = resp.content?.find((c: any) => c.type === "tool_use")?.input;
  if (!uso || uso.legivel === false || !uso.itens?.length) return json({ erro: "Não consegui ler o cupom. Tire outra foto, mais perto e com luz." }, 422);
  const itens = uso.itens.filter((i: any) => i.descricao && Number(i.valor) > 0).map((i: any) => ({
    descricao: String(i.descricao).slice(0, 120), quantidade: Number(i.quantidade) || 1, unidade: i.unidade ? String(i.unidade).slice(0, 4).toUpperCase() : "",
    valor_unit: Number(i.valor_unit) || null, valor: Math.round(Number(i.valor) * 100) / 100,
  }));
  const soma = itens.reduce((a: number, i: any) => a + i.valor, 0);
  return json({
    mercado: uso.mercado ? String(uso.mercado).slice(0, 60) : null,
    data: /^\d{4}-\d{2}-\d{2}$/.test(uso.data ?? "") ? uso.data : null,
    total: Number(uso.total) > 0 ? Math.round(Number(uso.total) * 100) / 100 : Math.round(soma * 100) / 100,
    desconto: Number(uso.desconto) || 0,
    itens,
    uso: resp.usage,
  });
});
