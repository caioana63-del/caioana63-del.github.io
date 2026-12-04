/* Runtime compartilhado pelo app publicado e pela copia local preparada. */
const CAMPO_AUTH = 'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token';
const CAMPO_PASSE = CAMPO_AUTH + ':aparelho-v1';
const SETE_DIAS = 7 * 24 * 60 * 60 * 1000;
const campo = {
  banco: null, fila: Promise.resolve(), precisaValidar: false, validadoEm: 0,
  validacao: null, pdf: null, salvando: false, rascunhoTimer: null,
  retry: null, tentativas: 0, idLaudo: '', preparado: false, tentativaLogin: false,
};

function abrirBancoCampo() {
  if (!campo.banco) campo.banco = new Promise((resolve, reject) => {
    const req = indexedDB.open('auditor-campo-' + new URL(SUPABASE_URL).hostname, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('registros');
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); campo.banco = null; }; resolve(req.result); };
    req.onerror = () => { campo.banco = null; reject(req.error); };
  });
  return campo.banco;
}
async function campoRegistro(metodo, chave, valor) {
  const banco = await abrirBancoCampo();
  return new Promise((resolve, reject) => {
    const tx = banco.transaction('registros', metodo === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('registros');
    const req = metodo === 'put' ? store.put(valor, chave) : store[metodo](chave);
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Armazenamento indisponível.'));
  });
}
function chaveCampo(uid, empresa) { return 'conta:' + uid + ':empresa:' + (empresa || 'legado'); }
async function lerBaseLocal(usuario, perfil) {
  const chave = chaveCampo(usuario.id, perfil.company_id);
  const salvo = await campoRegistro('get', chave);
  if (salvo) return salvo;
  const antiga = 'auditor_pro_user_' + usuario.id + '_v1';
  const dados = loadDB(antiga);
  let meta = {};
  try { meta = JSON.parse(localStorage.getItem(antiga + '_sync')) || {}; } catch (_) {}
  if (dados.contaId && dados.contaId !== usuario.id) throw new Error('A cópia local pertence a outra conta.');
  return { dados, meta };
}
function persistirCampo() {
  const chave = activeStorageKey;
  if (!chave) return Promise.reject(new Error('Conta não identificada.'));
  const snapshot = clonar({ dados: db, meta: syncMeta });
  const escrita = campo.fila.then(() => campoRegistro('put', chave, snapshot));
  campo.fila = escrita.catch(() => {});
  return escrita;
}
function incorporarNovasVistorias(remoto) {
  if (!remoto || !syncMeta.soNovos || !syncMeta.novos?.length) return false;
  const seguinte = normalizarDB(remoto.dados);
  const ids = new Set(syncMeta.novos);
  const locais = db.auditorias.filter(a => ids.has(a.id));
  // Merge only append-only inspections. Conflicting edits are never replaced automatically.
  for (const a of locais) {
    const existente = seguinte.auditorias.find(r => r.id === a.id);
    if (existente && (existente.finalizadoEm !== a.finalizadoEm || JSON.stringify(existente.paginas) !== JSON.stringify(normalizarDB({auditorias:[a]}).auditorias[0].paginas))) return false;
    if (!existente) seguinte.auditorias.push(a);
    if (!seguinte.locais.includes(a.local)) seguinte.locais.push(a.local);
    if (!seguinte.tipos.includes(a.tipo)) seguinte.tipos.push(a.tipo);
  }
  for (const acao of db.acoes) if (ids.has(acao.auditoriaId) && !seguinte.acoes.some(ac => ac.id === acao.id)) seguinte.acoes.push(acao);
  db = seguinte; aplicarPerfilAtual();
  syncMeta.revision = Number(remoto.revision); syncMeta.exists = true; syncMeta.pending = true;
  return true;
}
function sessaoGravada() {
  try {
    const s = JSON.parse(localStorage.getItem(CAMPO_AUTH));
    if (!s || !s.user || !s.access_token || !s.refresh_token) return null;
    const claims = JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return claims.sub === s.user.id && claims.session_id ? { id: s.user.id, sid: claims.session_id } : null;
  } catch (_) { return null; }
}
function lerPasseCampo() {
  try {
    const passe = JSON.parse(localStorage.getItem(CAMPO_PASSE));
    const s = sessaoGravada();
    if (!s || !passe || !passe.perfil.ativo || !passe.perfil.company_id || !Number.isFinite(passe.expira)
      || passe.expira <= Date.now() || passe.expira > Date.now() + SETE_DIAS
      || passe.usuario.id !== s.id || passe.perfil.id !== s.id || passe.sid !== s.sid
      || passe.empresa.id !== passe.perfil.company_id) return null;
    return passe;
  } catch (_) { return null; }
}
function lembrarAparelho() {
  const s = sessaoGravada();
  if (campo.precisaValidar || !authState.ready || !authState.empresa || !authState.profile.ativo || s?.id !== authState.user.id) return false;
  const p = authState.profile;
  localStorage.setItem(CAMPO_PASSE, JSON.stringify({
    sid: s.sid, expira: campo.validadoEm + SETE_DIAS,
    usuario: { id: s.id, email: authState.user.email },
    perfil: { id:p.id, company_id:p.company_id, nome:p.nome, matricula:p.matricula, cargo:p.cargo, ativo:p.ativo, pode_laudo:p.pode_laudo, acesso:p.acesso },
    empresa: { id:authState.empresa.id, nome:authState.empresa.nome, codigo:authState.empresa.codigo },
  }));
  return true;
}
function limparAcessoCampo() {
  localStorage.removeItem(CAMPO_PASSE);
  document.getElementById('confiarAparelho').checked = false;
  clearTimeout(campo.retry); clearTimeout(campo.rascunhoTimer);
  campo.precisaValidar = false; campo.validadoEm = 0; campo.pdf = null; campo.validacao = null;
  campo.idLaudo = ''; campo.tentativas = 0; campo.salvando = false;
}
function exibirIdentidadeCampo() {
  document.getElementById('managerMenu').classList.toggle('hidden', !ehGerente());
  document.getElementById('sessionInfo').innerHTML = `<strong>${esc(authState.profile.nome || authState.user.email)}</strong>${esc(authState.empresa?.nome || '')}<br>${campo.precisaValidar ? 'Modo de campo · dados locais' : ehGerente() ? 'Gerente' : 'Vistoriador'}`;
}
function abrirAreaCampo() {
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  exibirIdentidadeCampo();
  applySettings(); navigate('painel');
}
async function retomarOffline() {
  if (authState.recovery || new URLSearchParams(location.search).has('auth') || /type=recovery/.test(location.hash)) return false;
  if (authState.ready) return true;
  const passe = lerPasseCampo();
  if (!passe) return false;
  const epoch = authState.epoch;
  const chave = chaveCampo(passe.usuario.id, passe.perfil.company_id);
  const base = await campoRegistro('get', chave);
  if (epoch !== authState.epoch || !base || base.dados.contaId !== passe.usuario.id || !lerPasseCampo()) return false;
  authState.user = passe.usuario; authState.profile = passe.perfil; authState.empresa = passe.empresa;
  activeStorageKey = chave; authState.epoch++; authState.ready = true; authState.loading = false;
  db = normalizarDB(base.dados); syncMeta = base.meta;
  campo.precisaValidar = true; campo.validadoEm = passe.expira - SETE_DIAS;
  aplicarPerfilAtual(); await restaurarRascunho();
  if (!authState.ready || activeStorageKey !== chave) return false;
  abrirAreaCampo();
  definirStatusSync('Modo offline · laudos salvos neste aparelho', 'pending');
  return true;
}
function redeIndisponivel(erro) {
  if ([400,401,403,404].includes(Number(erro?.status))) return false;
  return !navigator.onLine || erro?.name === 'AuthRetryableFetchError' || erro?.status === 0
    || /failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout/i.test(erro?.message || '');
}
function sessaoDeCampoAtiva() {
  if (!authState.ready) return false;
  if ((!navigator.onLine || campo.precisaValidar) && Date.now() - campo.validadoEm >= SETE_DIAS) {
    bloquearConta(); mostrarAcesso('A autorização deste aparelho expirou. Entre com internet para renovar. Os laudos locais foram preservados.', true);
    return false;
  }
  return true;
}
async function validarParaEnvio() {
  if (!authState.ready || !navigator.onLine || !authState.client) return false;
  if (campo.validacao) return campo.validacao;
  const epoch = authState.epoch;
  const usuario = authState.user.id, empresa = authState.profile.company_id;
  const consulta = (async () => {
    try {
      const { data, error } = await authState.client.auth.getUser();
      if (error) throw error;
      if (data.user?.id !== usuario) throw Object.assign(new Error('A sessão mudou. Entre novamente.'), {status:401});
      const { data:p, error:e } = await authState.client.from(PROFILE_TABLE).select('*').eq('id', usuario).single();
      if (e) throw e;
      if (!p?.ativo || p.company_id !== empresa) throw Object.assign(new Error('Acesso alterado. Consulte o gerente para continuar.'), {status:403});
      if (epoch !== authState.epoch) return false;
      const mudou = campo.precisaValidar || p.acesso !== authState.profile.acesso;
      authState.profile = p; aplicarPerfilAtual(); campo.validadoEm = Date.now(); campo.precisaValidar = false;
      if (lerPasseCampo()) lembrarAparelho();
      exibirIdentidadeCampo();
      if (mudou && ['painel','config','equipe','gerencial'].includes(currentView)) navigate(currentView === 'gerencial' && !ehGerente() ? 'painel' : currentView);
      if (!p.pode_laudo && (syncMeta.novos?.length || db.auditorias.some(a => a.pdfPendente))) {
        definirStatusSync('Envio não autorizado. Laudos preservados no aparelho.', 'error'); return false;
      }
      return true;
    } catch (e) {
      if (epoch !== authState.epoch) return false;
      if (redeIndisponivel(e) || e.status >= 500) {
        campo.precisaValidar = true; definirStatusSync('Sem acesso ao servidor. Envio pendente.', 'pending');
        reagendarEnvio();
      } else {
        bloquearConta(); mostrarAcesso('Valide sua conta com internet. Os laudos não enviados continuam neste aparelho.', true);
      }
      return false;
    }
  })();
  campo.validacao = consulta;
  try { return await consulta; } finally { if (campo.validacao === consulta) campo.validacao = null; }
}
function reagendarEnvio() {
  clearTimeout(campo.retry);
  if (!authState.ready || !navigator.onLine || syncMeta.conflict) return;
  const espera = Math.min(120000, 5000 * 2 ** Math.min(5, campo.tentativas++));
  campo.retry = setTimeout(retomarEnvios, espera);
}
async function retomarEnvios() {
  if (!navigator.onLine) return;
  if (!authState.client) { await inicializarSupabase(); return; }
  if (!authState.ready) return;
  if (campo.precisaValidar && !await validarParaEnvio()) return;
  if (syncMeta.pending) await sincronizarConta();
  if (authState.ready && !syncMeta.conflict && !syncMeta.pending) {
    await enviarPDFsPendentes();
    if (authState.ready && !syncMeta.pending && !db.auditorias.some(a => a.pdfPendente)) definirStatusSync('Dados sincronizados');
  }
  atualizarEtiquetasEnvio();
}
function chaveRascunho() { return 'rascunho:' + activeStorageKey; }
function salvarRascunho(imediato = false) {
  clearTimeout(campo.rascunhoTimer);
  if (!authState.ready || !dadosAuditoria || campo.salvando) return;
  const chave = chaveRascunho(), epoch = authState.epoch;
  function gravar() {
    if (epoch !== authState.epoch || !dadosAuditoria || campo.salvando) return;
    campoRegistro('put', chave, clonar({ auditoria:dadosAuditoria, pagina:paginaAtual })).catch(() => {
      definirStatusSync('Sem espaço para guardar o rascunho. Não feche o app.', 'error');
    });
  }
  if (imediato) gravar(); else campo.rascunhoTimer = setTimeout(gravar, 200);
}
async function restaurarRascunho() {
  const epoch = authState.epoch;
  const salvo = await campoRegistro('get', chaveRascunho());
  if (epoch !== authState.epoch || !salvo?.auditoria || salvo.auditoria.proprietarioId !== authState.user.id) return;
  if (db.auditorias.some(a => a.id === salvo.auditoria.id)) { await descartarRascunho(); return; }
  const normalizada = normalizarDB({ auditorias:[salvo.auditoria] }).auditorias[0];
  if (!normalizada?.paginas.length) return;
  dadosAuditoria = normalizada; paginaAtual = Math.min(Math.max(0, salvo.pagina || 0), normalizada.paginas.length - 1);
  humorSelecionado = normalizada.humor;
}
function descartarRascunho() {
  clearTimeout(campo.rascunhoTimer);
  return campoRegistro('delete', chaveRascunho()).catch(() => {});
}
function textoEnvio(a) {
  if ((syncMeta.novos || []).includes(a.id)) return 'Salvo no aparelho · aguardando envio';
  if (a.pdfPendente) return 'Vistoria sincronizada · PDF em preparação';
  return 'Vistoria sincronizada';
}
function atualizarEtiquetasEnvio() {
  document.querySelectorAll('[data-envio-laudo]').forEach(el => {
    const a = db.auditorias.find(it => it.id === el.dataset.envioLaudo);
    if (a) { el.textContent = textoEnvio(a); el.classList.toggle('enviado', !(syncMeta.novos || []).includes(a.id)); }
  });
}
async function enviarPDFsPendentes() {
  if (campo.pdf) return campo.pdf;
  if (!authState.ready || campo.precisaValidar || !navigator.onLine || syncMeta.conflict || syncMeta.pending) return;
  const epoch = authState.epoch, uid = authState.user.id, chave = activeStorageKey;
  const pendentes = db.auditorias.filter(a => a.pdfPendente);
  if (!pendentes.length) return;
  const trabalho = (async () => {
    if (!await validarParaEnvio() || epoch !== authState.epoch) return;
    for (const a of pendentes) {
      if (!navigator.onLine || epoch !== authState.epoch || campo.precisaValidar) return;
      try {
        const pdfKey = 'pdf:' + chave + ':' + a.id;
        const pdf = await campoRegistro('get', pdfKey) || await gerarPDFDoRelatorio(a);
        if (epoch !== authState.epoch || !navigator.onLine || campo.precisaValidar) return;
        const caminho = uid + '/laudo_' + a.id.replace(/[^a-zA-Z0-9_-]/g, '') + '.pdf';
        const { error } = await authState.client.storage.from(PDF_BUCKET).upload(caminho, pdf, { contentType:'application/pdf', upsert:true });
        if (error) throw error;
        if (epoch !== authState.epoch) return;
        const atual = db.auditorias.find(item => item.id === a.id);
        if (!atual) continue;
        atual.pdfStoragePath = caminho; atual.pdfEnviadoEm = new Date().toISOString(); atual.pdfPendente = false;
        if (!await saveDB()) { atual.pdfPendente = true; throw new Error('Cópia local não atualizada.'); }
        await campoRegistro('delete', pdfKey);
        atualizarEtiquetasEnvio();
        if (currentView === 'relatorio' && campo.idLaudo === a.id && !relatorioExterno) abrirRelatorio(a.id);
      } catch (e) {
        if (epoch === authState.epoch) { definirStatusSync('PDF pendente · nova tentativa automática', 'pending'); reagendarEnvio(); }
        break;
      }
    }
  })();
  campo.pdf = trabalho;
  try { await trabalho; } finally { if (campo.pdf === trabalho) campo.pdf = null; }
}
async function guardarPDF(auditoria, arquivo) {
  if (!authState.ready || relatorioExterno || !db.auditorias.some(a => a.id === auditoria.id)) return;
  const epoch = authState.epoch;
  try {
    if (arquivo) await campoRegistro('put', 'pdf:' + activeStorageKey + ':' + auditoria.id, arquivo);
    if (epoch !== authState.epoch) return;
    auditoria.pdfPendente = true;
    await saveDB(syncMeta.novos?.includes(auditoria.id) ? auditoria.id : '');
    atualizarEtiquetasEnvio();
  } catch (_) { if (epoch === authState.epoch) definirStatusSync('Não foi possível guardar o PDF. O laudo continua no aparelho.', 'error'); }
}
function htmlProntidaoOffline() {
  const passe = lerPasseCampo();
  const ativo = passe && passe.usuario.id === authState.user.id;
  const pronto = ativo && campo.preparado;
  return `<div class="card campo-ready"><h3>Trabalho offline</h3><strong>${pronto ? 'Aparelho pronto para o campo' : 'Aparelho ainda não preparado'}</strong><p class="muted">${ativo ? 'Autorização local até ' + esc(dataHora(passe.expira)) + '. ' : ''}Use somente em um aparelho de confiança. O primeiro acesso é online; a vistoria, as fotos e o PDF podem ser salvos sem sinal. Para enviar à gestão, reabra o app com internet.</p>${!pronto ? '<button class="btn secondary full" onclick="habilitarCampo(this)">Preparar este aparelho</button>' : ''}</div>`;
}
async function habilitarCampo(botao) {
  if (!navigator.onLine || !authState.ready) return alert('Conecte-se à internet para preparar este aparelho.');
  botao.disabled = true;
  try {
    if (!await validarParaEnvio()) return;
    await iniciarPWA();
    if (!campo.preparado) throw new Error('Não foi possível preparar os arquivos offline. Abra o aplicativo em HTTPS e tente novamente.');
    if (!lembrarAparelho()) throw new Error('Entre novamente com a conta vinculada à empresa para habilitar o acesso offline.');
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    renderConfig();
  } catch (e) { alert(e.message || 'Não foi possível preparar o aparelho.'); }
  finally { botao.disabled = false; }
}
window.addEventListener('pagehide', () => salvarRascunho(true));
window.addEventListener('storage', e => {
  if (e.key === CAMPO_AUTH && authState.ready && sessaoGravada()?.id !== authState.user?.id) bloquearConta();
});

let consultaEquipeEmAndamento = false;
async function ultimosLaudosDaEquipe() {
  const area = document.getElementById('ultimosLaudosEquipe');
  if (!area || !ehGerente() || !authState.empresa || consultaEquipeEmAndamento) return;
  consultaEquipeEmAndamento = true;
  const epoch = authState.epoch;
  try {
    const { data, error } = await authState.client.from(CLOUD_TABLE)
      .select('owner_id,auditorias:dados->auditorias,updated_at').order('updated_at', { ascending:false }).limit(8);
    if (error) throw error;
    if (epoch !== authState.epoch || !area.isConnected || !ehGerente()) return;
    const ultimas = [];
    managerRows = (data || []).map(c => {
      const base = normalizarDB({ auditorias:c.auditorias });
      for (const a of base.auditorias) ultimas.push({ owner:c.owner_id, a });
      return { owner_id:c.owner_id, dados:base };
    });
    ultimas.sort((a, b) => new Date(b.a.finalizadoEm) - new Date(a.a.finalizadoEm));
    area.innerHTML = ultimas.length ? ultimas.slice(0, 4).map(({owner, a}) =>
      `<div class="list-row"><div><b>${esc(a.tipo)}</b><p class="muted">${esc(a.local)} · ${esc(a.nomeFuncionario)} · ${esc(dataHora(a.finalizadoEm))}</p></div><button class="btn secondary" onclick="abrirLaudoGerencial('${esc(owner)}','${esc(a.id)}')">Ver laudo</button></div>`
    ).join('') : '<p class="muted">Nenhum laudo da equipe recebido até agora.</p>';
  } catch (_) {
    if (epoch === authState.epoch && area.isConnected) area.innerHTML = '<p class="muted">Não foi possível consultar a equipe agora.</p><button class="btn secondary" onclick="ultimosLaudosDaEquipe()">Tentar novamente</button>';
  } finally { consultaEquipeEmAndamento = false; }
}