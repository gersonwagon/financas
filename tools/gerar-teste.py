# Gera teste/index.html: cópia do app para amigos testarem.
# Diferenças: dados só no celular (localStorage), sem login, começa em branco,
# recebimentos (vários pagamentos somam a renda do mês), backup exportar/importar.
# Uso: python3 tools/gerar-teste.py
import pathlib, json

raiz = pathlib.Path(__file__).resolve().parent.parent
s = (raiz / 'index.html').read_text()

def troca(velho, novo):
    global s
    n = s.count(velho)
    assert n == 1, f'esperava 1 ocorrência, achei {n}: {velho[:80]!r}'
    s = s.replace(velho, novo)

# ---------- cabeçalho / ícones ----------
troca('<link rel="manifest" href="manifest.json">', '<link rel="manifest" href="manifest.json">\n<meta name="description" content="Controle de gastos, metas e contas. Os dados ficam só neste celular.">')
troca('<link rel="apple-touch-icon" href="icon-180.png">', '<link rel="apple-touch-icon" href="../icon-180.png">')

# ---------- banco local no lugar do Supabase ----------
CLIENTE = r"""
/* ---------- banco local: os dados ficam só neste aparelho (localStorage) ---------- */
const CHAVE_DB = 'financas_local_v1';
function semente() {
  const agora = new Date().toISOString();
  const cats = ['Mercado', 'Alimentação', 'Padaria', 'Combustível', 'Transporte', 'Farmácia', 'Saúde', 'Casa', 'Lazer', 'Vestuário', 'Presentes', 'Outros'];
  const formas = ['Pix', 'Débito', 'Crédito', 'Dinheiro'];
  return {
    categorias: cats.map((nome, i) => ({ id: i + 1, nome, ordem: i, ativa: true, criado_em: agora })),
    formas_pagamento: formas.map((nome, i) => ({ id: 100 + i, nome, ordem: i, ativa: true, criado_em: agora })),
    meses: [], metas: [], lancamentos: [], compras: [], itens_catalogo: [], compra_itens: [],
    contas_modelo: [], contas_mes: [], recebimentos: [],
  };
}
let DB;
try { DB = JSON.parse(localStorage.getItem(CHAVE_DB)); } catch (_) { DB = null; }
const PRIMEIRA_VEZ = !DB;
if (!DB) DB = semente();
if (!DB.recebimentos) DB.recebimentos = [];
const gravarDB = () => { try { localStorage.setItem(CHAVE_DB, JSON.stringify(DB)); } catch (e) { aviso('Sem espaço para salvar neste celular'); } };
if (PRIMEIRA_VEZ) gravarDB();
try { navigator.storage?.persist?.(); } catch (_) {}
let seqId = Math.max(1000, ...Object.values(DB).flat().map(r => Number(r.id) || 0)) + 1;
const PADROES = {
  categorias: { ativa: true }, formas_pagamento: { ativa: true }, itens_catalogo: { ativo: true },
  compras: { status: 'aberta' }, compra_itens: { marcado: false }, contas_mes: { pago: false }, contas_modelo: { ativa: true },
};
function consulta(tabela) {
  const filtros = []; const ord = []; let lim = null, rng = null, modo = 'select', dados = null, unico = 0, embutir = [], conf = [], ignorar = false;
  const q = {
    select(cols) { if (cols && cols.includes('(')) embutir = [...cols.matchAll(/(\w+)\(/g)].map(m => m[1]); return q; },
    eq(c, v) { filtros.push(r => r[c] == v); return q; }, neq(c, v) { filtros.push(r => r[c] != v); return q; },
    gte(c, v) { filtros.push(r => r[c] >= v); return q; }, lte(c, v) { filtros.push(r => r[c] <= v); return q; },
    in(c, vs) { filtros.push(r => vs.includes(r[c])); return q; }, not(c) { filtros.push(r => r[c] != null); return q; },
    order(c, o = {}) { ord.push([c, o.ascending !== false]); return q; }, limit(n) { lim = n; return q; }, range(a, z) { rng = [a, z]; return q; },
    maybeSingle() { unico = 1; return q; }, single() { unico = 2; return q; },
    insert(p) { modo = 'insert'; dados = Array.isArray(p) ? p : [p]; return q; },
    update(p) { modo = 'update'; dados = p; return q; }, delete() { modo = 'delete'; return q; },
    upsert(p, o = {}) { modo = 'upsert'; dados = Array.isArray(p) ? p : [p]; conf = (o.onConflict || 'id').split(',').filter(c => c !== 'user_id'); ignorar = !!o.ignoreDuplicates; return q; },
    then(ok, falha) { try { ok(executar()); } catch (e) { falha ? falha(e) : ok({ data: null, error: e }); } },
  };
  function executar() {
    const T = DB[tabela] = DB[tabela] || [];
    const limpa = p => { const { user_id, ...r } = p; return r; };
    if (modo === 'insert') {
      const novos = dados.map(p => ({ ...(PADROES[tabela] || {}), criado_em: new Date().toISOString(), ...limpa(p), id: seqId++ }));
      T.push(...novos); gravarDB(); return { data: unico ? novos[0] : novos, error: null };
    }
    if (modo === 'upsert') {
      for (const p0 of dados) { const p = limpa(p0); const ex = T.find(r => conf.every(c => r[c] == p[c]));
        if (ex) { if (!ignorar) Object.assign(ex, p); } else T.push({ ...(PADROES[tabela] || {}), criado_em: new Date().toISOString(), ...p, id: seqId++ }); }
      gravarDB(); return { data: null, error: null };
    }
    let r = T.filter(x => filtros.every(fn => fn(x)));
    if (modo === 'update') { r.forEach(x => Object.assign(x, limpa(dados))); gravarDB(); return { data: r, error: null }; }
    if (modo === 'delete') { DB[tabela] = T.filter(x => !r.includes(x)); gravarDB(); return { data: null, error: null }; }
    r = r.slice();
    for (const [c, asc] of ord.slice().reverse()) r.sort((a, z) => (a[c] > z[c] ? 1 : a[c] < z[c] ? -1 : 0) * (asc ? 1 : -1));
    if (rng) r = r.slice(rng[0], rng[1] + 1); if (lim) r = r.slice(0, lim);
    r = r.map(x => { const y = { ...x }; for (const e of embutir) y[e] = (DB[e] || []).filter(z => z.compra_id === x.id).map(z => ({ ...z })); return y; });
    if (unico) return { data: r[0] ?? null, error: null };
    return { data: r, error: null };
  }
  return q;
}
const sb = {
  from: consulta,
  auth: { getSession: async () => ({ data: { session: null } }), signInWithPassword: async () => ({ error: null }), signOut: async () => {} },
  storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: null }) }) },
};
"""
inicio = s.index("import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';")
fim = s.index("/* ---------- utilidades ---------- */")
s = s[:inicio] + s[fim:]
troca("/* ---------- estado ---------- */", CLIENTE + "\n/* ---------- estado ---------- */")

# ícones para as categorias iniciais
troca("  'demais': ['demais',", "  'alimentação': ['almoco', '<path d=\"M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 0-3 2-3 5s1 4 3 4v9\"/>'],\n  'combustível': ['gasolina', '<path d=\"M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M4 10h10M14 8l3 2v7a1.5 1.5 0 0 0 3 0V8l-3-3\"/>'],\n  'presentes': ['casal', '<rect x=\"4\" y=\"9\" width=\"16\" height=\"11\" rx=\"1.5\"/><path d=\"M3 9h18M12 9v11M12 9c-2-4-6-4-6-1.5S10 9 12 9zm0 0c2-4 6-4 6-1.5S14 9 12 9z\"/>'],\n  'outros': ['demais', '<circle cx=\"6\" cy=\"12\" r=\"1.4\"/><circle cx=\"12\" cy=\"12\" r=\"1.4\"/><circle cx=\"18\" cy=\"12\" r=\"1.4\"/>'],\n  'demais': ['demais',")

# ---------- recebimentos ----------
troca("lanc: { cent: 0, cat: null,", "lanc: { tipo: 'gasto', origem: 'Salário', cent: 0, cat: null,")
RECEB = r"""
/* ---------- recebimentos (somam a renda do mês) ---------- */
const ORIGENS = ['Salário', 'Pró-labore', 'Comissão', 'Freela', 'Aluguel', 'Reembolso', 'Outros'];
async function recebimentosDoMes(mi) {
  const { data } = await sb.from('recebimentos').select('*').gte('data', mi).lte('data', mi.slice(0, 8) + '31').order('data').order('id');
  return data || [];
}
async function rendaDoMes(mi) { return (await recebimentosDoMes(mi)).reduce((a, x) => a + Number(x.valor), 0); }
async function abrirRecebimentos(m, aoMudar) {
  const mi = mesISO(m.y, m.m);
  const R = await recebimentosDoMes(mi);
  const tot = R.reduce((a, x) => a + Number(x.valor), 0);
  const dia = (m.y === hoje.getFullYear() && m.m === hoje.getMonth() + 1) ? hojeISO() : mi;
  abrirSheet(`
    <h2>Recebimentos de ${esc(rotuloMes(m))}</h2>
    <p class="small muted">A soma é a renda do mês.</p>
    <div class="lista" style="margin:10px 0">${R.map(x => `<div class="item"><div class="grow"><div class="nome">${esc(x.origem)}</div>
      <div class="small muted">${x.data.slice(8, 10)}/${x.data.slice(5, 7)}${x.obs ? ' · ' + esc(x.obs) : ''}</div></div>
      <div class="num" style="font-weight:600">${brl(x.valor)}</div>
      <button class="link small" data-del-rec="${x.id}" aria-label="Excluir ${esc(x.origem)} de ${brl(x.valor)}">Excluir</button></div>`).join('') || '<div class="vazio">Nenhum recebimento neste mês.</div>'}</div>
    <div class="row between"><b>Total</b><b class="num">${brl(tot)}</b></div>
    <div class="folha stack" style="margin-top:14px">
      <label class="campo"><span>Origem</span><select class="in" id="rc-o">${ORIGENS.map(o => `<option>${o}</option>`).join('')}</select></label>
      <div class="row"><label class="campo" style="width:45%"><span>Valor (R$)</span><input class="in num" id="rc-v" inputmode="decimal" placeholder="0,00"></label>
      <label class="campo grow"><span>Data</span><input class="in" type="date" id="rc-d" value="${dia}"></label></div>
      <label class="campo"><span>Observação</span><input class="in" id="rc-obs" placeholder="Opcional"></label>
      <button class="btn bloco" id="rc-s">Adicionar recebimento</button>
    </div>`, (sh, fechar) => {
    sh.querySelectorAll('[data-del-rec]').forEach(b => b.addEventListener('click', async () => {
      await sb.from('recebimentos').delete().eq('id', Number(b.dataset.delRec));
      fechar(); aviso('Recebimento excluído'); aoMudar?.(); abrirRecebimentos(m, aoMudar);
    }));
    $('#rc-s', sh).addEventListener('click', async () => {
      const v = parseValor($('#rc-v', sh).value); if (v <= 0) return aviso('Digite o valor recebido');
      await sb.from('recebimentos').insert({ data: $('#rc-d', sh).value || dia, valor: v, origem: $('#rc-o', sh).value, obs: $('#rc-obs', sh).value.trim() || null });
      fechar(); aviso(`Recebimento de ${brl(v)} lançado`); aoMudar?.();
    });
  });
}
async function salvarRec() {
  const L = S.lanc;
  if (L.cent <= 0) return aviso('Digite o valor recebido');
  const valor = L.cent / 100;
  await sb.from('recebimentos').insert({ data: L.data, valor, origem: L.origem, obs: L.obs.trim() || null });
  vibrar();
  L.cent = 0; L.obs = ''; L.data = hojeISO();
  await renderLancar().catch(erro);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const c = $('.canhoto');
  if (c) {
    $('.valor-grande', c).innerHTML = `<span class="rs">R$</span>${brlCurto(valor)}`;
    $('#meta-linha', c).textContent = `${L.origem} · entrou na renda do mês`;
    c.insertAdjacentHTML('beforeend', '<div class="carimbo">RECEBIDO</div>');
    setTimeout(() => { if (S.lanc.cent === 0) { $('.carimbo', c)?.remove(); $('.valor-grande', c).innerHTML = '<span class="rs">R$</span>0,00'; mostrarMetaCategoria(); } }, 1400);
  }
}
"""
troca("async function renderLancar() {", RECEB + "\nasync function renderLancar() {")

# Lançar: alternar Gasto / Recebido
troca("""  el.innerHTML = `
    <div class="canhoto">
      <div class="rotulo">Novo gasto</div>""", """  const rec = L.tipo === 'rec';
  el.innerHTML = `
    <div class="chips" id="tipo-l" role="group" aria-label="Tipo de lançamento" style="margin-bottom:12px">
      <button class="chip" data-t="gasto" aria-pressed="${!rec}">Gasto</button><button class="chip" data-t="rec" aria-pressed="${rec}">Recebido</button></div>
    <div class="canhoto">
      <div class="rotulo">${rec ? 'Novo recebimento' : 'Novo gasto'}</div>""")
troca("""    <div class="secao-t">Categoria</div>
    <div class="grade-cat" id="ch-cat">""", """    ${rec ? `<div class="secao-t">Origem</div>
    <div class="chips" id="ch-origem">${ORIGENS.map(o => `<button class="chip" data-o="${o}" aria-pressed="${L.origem === o}">${o}</button>`).join('')}</div>` : `<div class="secao-t">Categoria</div>
    <div class="grade-cat" id="ch-cat">""")
troca("""    <div class="chips" id="ch-forma">${S.formas.map(f => `<button class="chip" data-id="${f.id}" aria-pressed="${L.forma === f.id}">${esc(f.nome)}</button>`).join('')}</div>""",
      """    <div class="chips" id="ch-forma">${S.formas.map(f => `<button class="chip" data-id="${f.id}" aria-pressed="${L.forma === f.id}">${esc(f.nome)}</button>`).join('')}</div>`}""")
troca('<button class="btn bloco" id="l-salvar" style="margin-top:14px">Lançar gasto</button>',
      '<button class="btn bloco" id="l-salvar" style="margin-top:14px">${rec ? \'Lançar recebimento\' : \'Lançar gasto\'}</button>')
troca("""  el.querySelectorAll('#ch-cat button').forEach(b => b.addEventListener('click', () => {""",
      """  el.querySelectorAll('#tipo-l .chip').forEach(b => b.addEventListener('click', () => { L.tipo = b.dataset.t; renderLancar().catch(erro); }));
  el.querySelectorAll('#ch-origem .chip').forEach(b => b.addEventListener('click', () => {
    L.origem = b.dataset.o; el.querySelectorAll('#ch-origem .chip').forEach(x => x.setAttribute('aria-pressed', x === b));
  }));
  el.querySelectorAll('#ch-cat button').forEach(b => b.addEventListener('click', () => {""")
troca("""  const L = S.lanc; if (!L.cat) { alvo.textContent = 'Escolha a categoria'; return; }""",
      """  const L = S.lanc;
  if (L.tipo === 'rec') { const mi = L.data.slice(0, 8) + '01'; const r = await rendaDoMes(mi); alvo.textContent = `Renda do mês até agora: ${brl(r)}`; return; }
  if (!L.cat) { alvo.textContent = 'Escolha a categoria'; return; }""")
troca("""async function salvarLanc() {
  const L = S.lanc;""", """async function salvarLanc() {
  const L = S.lanc;
  if (L.tipo === 'rec') return salvarRec();""")

# Contas: renda = soma dos recebimentos
troca("const C = cr.data; const renda = mr.data ? Number(mr.data.renda) : 0;", "const C = cr.data; const renda = await rendaDoMes(mi);")
troca("""      <div class="folha vazio"><p>Este mês ainda não tem contas.</p>
      <button class="btn" id="gerar-contas">Criar contas a partir de ${esc(rotuloMes(somaMes(m, -1)))}</button></div>`;
    ligarNavMes(el, 'mesContas', renderContas);
    $('#gerar-contas', el).addEventListener('click', () => gerarContas(m));""",
"""      <div class="folha" style="margin-bottom:12px"><div class="row between"><span class="muted small">Renda do mês</span><button class="link num" id="ed-renda">${brl(renda)}</button></div></div>
      <div class="folha vazio"><p>Este mês ainda não tem contas.</p>
      <div class="stack"><button class="btn" id="nova-conta">Adicionar conta</button>
      <button class="btn sec" id="gerar-contas">Copiar contas de ${esc(rotuloMes(somaMes(m, -1)))}</button></div></div>`;
    ligarNavMes(el, 'mesContas', renderContas);
    $('#gerar-contas', el).addEventListener('click', () => gerarContas(m));
    $('#nova-conta', el).addEventListener('click', () => editarConta(null, m));
    $('#ed-renda', el).addEventListener('click', () => abrirRecebimentos(m, () => renderContas().catch(erro)));""")
ini = s.index("  $('#ed-renda', el).addEventListener('click', () => abrirSheet(`")
fim = s.index("async function gerarContas(m) {")
s = s[:ini] + "  $('#ed-renda', el).addEventListener('click', () => abrirRecebimentos(m, () => renderContas().catch(erro)));\n}\n\n" + s[fim:]
troca('<span class="muted small">Renda do mês</span><button class="link num" id="ed-renda">${brl(renda)}</button></div>\n      <div class="resumo-contas">',
      '<span class="muted small">Renda do mês (recebimentos)</span><button class="link num" id="ed-renda">${brl(renda)}</button></div>\n      <div class="resumo-contas">')

# ---------- mercado: sem foto do cupom (não cabe no armazenamento local) ----------
troca("""      <label class="campo"><span>Foto do cupom (opcional)</span><input class="in" type="file" id="fx-foto" accept="image/*" capture="environment"></label>\n""", "")
troca("const foto = $('#fx-foto', sh).files[0];", "const foto = null;")

# ---------- Meta e +: backup no lugar de "Sair" ----------
ini = s.index('<div class="folha" style="margin-top:28px"><div class="small muted">Conectado como</div>')
fim = s.index('Sair</button></div>`;') + len('Sair</button></div>`;')
s = s[:ini] + """<h2 style="margin-top:24px">Backup</h2>
    <div class="folha stack" style="margin-top:8px"><p class="small muted">Seus dados ficam só neste celular. Guarde um backup de vez em quando (no Arquivos, iCloud ou WhatsApp).</p>
    <button class="btn sec bloco" id="bk-exp">Exportar backup</button>
    <label class="btn sec bloco" style="display:flex;justify-content:center;align-items:center;box-sizing:border-box;width:100%">Restaurar backup<input type="file" id="bk-imp" accept="application/json,.json" hidden></label></div>`;""" + s[fim:]
troca("  $('#sair', el).addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });", r"""  $('#bk-exp', el).addEventListener('click', async () => {
    const nome = `financas-backup-${hojeISO()}.json`;
    const arq = new File([JSON.stringify(DB)], nome, { type: 'application/json' });
    try { if (navigator.canShare?.({ files: [arq] })) { await navigator.share({ files: [arq], title: nome }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(arq); a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $('#bk-imp', el).addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    let novo; try { novo = JSON.parse(await f.text()); } catch (_) { return aviso('Arquivo de backup inválido'); }
    if (!novo || !Array.isArray(novo.lancamentos) || !Array.isArray(novo.categorias)) return aviso('Arquivo de backup inválido');
    abrirSheet(`<h2>Restaurar backup?</h2><p class="small muted" style="margin:8px 0 14px">Os dados atuais deste celular serão substituídos pelos do arquivo (${novo.lancamentos.length} lançamentos).</p>
      <button class="btn perigo bloco" id="bk-ok">Substituir e restaurar</button>`, (sh) => {
      $('#bk-ok', sh).addEventListener('click', () => { localStorage.setItem(CHAVE_DB, JSON.stringify(novo)); location.reload(); });
    });
  });""")

# ---------- sem login: entra direto ----------
ini = s.index("if (location.search) history.replaceState(null, '', location.pathname);")
fim = s.index("</script>", ini)
s = s[:ini] + r"""entrarNoApp({ id: 'local', email: 'este celular' }).then(() => {
  if (!PRIMEIRA_VEZ) return;
  abrirSheet(`<h2>Bem-vindo</h2>
    <p style="margin:8px 0">Seus dados ficam guardados só neste celular, sem conta e sem senha.</p>
    <p class="small muted" style="margin-bottom:14px">Para não perder nada: no Safari, toque em Compartilhar e depois em <b>Adicionar à Tela de Início</b>, e use sempre por esse ícone. De vez em quando, exporte um backup em <b>Meta e +</b>.</p>
    <button class="btn bloco" id="bv-ok">Começar</button>`, (sh, fechar) => $('#bv-ok', sh).addEventListener('click', fechar));
});
""" + s[fim:]

s = s.replace("'ultimaForma'", "'teste_ultimaForma'")
s = s.replace('</style>', '#fx-qr,#fx-qr-info{display:none}\n</style>', 1)
assert 'supabase.co' not in s and 'sb_publishable' not in s
out = raiz / 'teste'; out.mkdir(exist_ok=True)
(out / 'index.html').write_text(s)
(out / 'manifest.json').write_text(json.dumps({
  "name": "Finanças pessoais", "short_name": "Finanças", "start_url": "./", "scope": "./", "display": "standalone",
  "background_color": "#EEF2EE", "theme_color": "#1F4D3A",
  "icons": [{"src": "../icon-192.png", "sizes": "192x192", "type": "image/png"}, {"src": "../icon-512.png", "sizes": "512x512", "type": "image/png"}]
}, ensure_ascii=False, indent=2))
print('ok', len(s))
