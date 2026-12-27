// Copia os dados do app de finanças para esta planilha, todo dia às 6h.
// Sem senha: a função do Supabase confere a sua identidade Google.
const URL_DADOS = 'https://mslsicszlhsnpxtuvqng.supabase.co/functions/v1/planilha';

function atualizar() {
  const resp = UrlFetchApp.fetch(URL_DADOS, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() },
    muteHttpExceptions: true,
  });
  if (resp.getResponseCode() !== 200) throw new Error('Falha ao buscar os dados (' + resp.getResponseCode() + '): ' + resp.getContentText());
  const dados = JSON.parse(resp.getContentText());
  const ss = SpreadsheetApp.getActive();
  Object.keys(dados.abas).forEach(function (nome) {
    const aba = dados.abas[nome];
    const sh = ss.getSheetByName(nome) || ss.insertSheet(nome);
    sh.clearContents();
    const linhas = [aba.cab].concat(aba.linhas);
    sh.getRange(1, 1, linhas.length, aba.cab.length).setValues(linhas);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, aba.cab.length).setFontWeight('bold');
    aba.cab.forEach(function (c, i) {
      if (/Valor|Renda|Contas|Investimentos|Extra|Saldo|Gasto|Meta|Sobra/.test(c) && aba.linhas.length) {
        sh.getRange(2, i + 1, aba.linhas.length, 1).setNumberFormat('R$ #,##0.00');
      }
    });
  });
  const info = ss.getSheetByName('Sobre') || ss.insertSheet('Sobre', 0);
  info.clearContents();
  info.getRange(1, 1, 3, 1).setValues([
    ['Dados copiados do app de finanças. Não edite as outras abas: são substituídas todo dia.'],
    ['Última atualização: ' + Utilities.formatDate(new Date(dados.atualizado), 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm')],
    ['Para atualizar agora: menu Finanças → Atualizar agora.'],
  ]);
  const vazia = ss.getSheetByName('Página1') || ss.getSheetByName('Sheet1');
  if (vazia && ss.getSheets().length > 1) ss.deleteSheet(vazia);
}

// Rode uma vez: cria a atualização diária às 6h e já atualiza agora.
function instalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('atualizar').timeBased().everyDays(1).atHour(6).inTimezone('America/Sao_Paulo').create();
  atualizar();
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Finanças').addItem('Atualizar agora', 'atualizar').addToUi();
}
