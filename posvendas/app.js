const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
// Aberto dentro do sistema unificado (menu Administrativo/Pós-vendas)? Ver "DENTRO DO SISTEMA UNIFICADO".
const EMBUTIDO = window.self !== window.top;
if (EMBUTIDO) document.documentElement.classList.add("embutido");

const MONTH_NAMES = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const ESTORNO_ATE_PARCELA = 5;       // atraso até essa parcela = risco de estorno de comissão
const DIAS_PROXIMOS = 5;             // "vencem nos próximos X dias" na fila de hoje
const HORIZONTE_DIAS = 180;          // até quando gerar parcelas futuras na ficha
const AGING = [
  { label: "1 a 5 dias", min: 1, max: 5 },
  { label: "6 a 15 dias", min: 6, max: 15 },
  { label: "16 a 30 dias", min: 16, max: 30 },
  { label: "31 a 60 dias", min: 31, max: 60 },
  { label: "Mais de 60 dias", min: 61, max: Infinity },
];

const ORDEM_CLIENTES_KEY = "posvendas-clientes-ordem";
function lerOrdemClientes() {
  try { return localStorage.getItem(ORDEM_CLIENTES_KEY) === "assembleia" ? "assembleia" : "vencimento"; } catch (e) { return "vencimento"; }
}
let state = {
  session: null,
  authMode: "login",
  activeTab: "hoje",
  hasAccess: false,
  modo: null,             // "completo" | "vendedor" (ver descobrirModo)
  meuVendedor: null,      // nome do vendedor logado, no modo vendedor
  vendedoresPorEmail: new Map(), // e-mail (minúsculo) → nome do vendedor (para mostrar quem registrou)
  contatosVendedores: [], // contatos registrados por vendedores nos últimos dias (Fila de hoje do Caio)
  vendas: [],
  grupos: new Map(),      // "adm|grupo" -> dia_vencimento
  cobranca: new Map(),    // venda_id -> posvendas_cobranca
  pagamentos: new Map(),  // venda_id -> Map(numero -> pagamento)
  lances: new Map(),      // venda_id -> Map(numero -> oferta de lance feita)
  comissaoAte: new Map(), // venda_id -> { ate_parcela, recebido_em } (mapa de comissão do administrativo)
  pagasAdm: new Map(),    // venda_id -> Map(numero -> pagamento vindo do administrativo), calculado em recalcular()
  lancesOk: true,         // false se a tabela posvendas_lances ainda não existir
  controle: new Map(),    // venda_id -> "Controle feito" (primeiro contato do pós-vendas)
  controleOk: true,       // false se a tabela posvendas_controle ainda não existir
  clientesInicio: 2,      // primeira parcela mostrada na grade da aba Clientes
  producaoMes: (() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); })(), // abas Clientes e Confirmações
  lembretes: [],
  promessas: [],          // anotações do tipo promessa ainda não resolvidas
  situacoes: new Map(),   // venda_id -> resultado de calcSituacao
  fichaId: null,
  filters: {
    clientes: { search: "", adm: "", vendedor: "", situacao: "", controle: "", tipo: "", ordem: lerOrdemClientes() },
    confirmacoes: { search: "", adm: "", vendedor: "", comissao: "", tipo: "" },
    adimplencia: { adm: "", vendedor: "" },
  },
};

// ---------- tema claro/escuro (mesma chave do administrativo) ----------
const THEME_KEY = "infinity-admin-theme";
function currentTheme() { return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"; }
function setTheme(theme, save) {
  const root = document.documentElement;
  root.classList.add("theme-transition");
  if (theme === "light") root.setAttribute("data-theme", "light"); else root.removeAttribute("data-theme");
  if (save) { try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* sem armazenamento: só vale nesta visita */ } }
  const next = theme === "light" ? "escuro" : "claro";
  document.querySelectorAll("#theme-toggle, #theme-toggle-auth").forEach((b) => { b.title = "Mudar para o tema " + next; });
  setTimeout(() => root.classList.remove("theme-transition"), 350);
}
document.querySelectorAll("#theme-toggle, #theme-toggle-auth").forEach((b) => {
  b.title = "Mudar para o tema " + (currentTheme() === "light" ? "escuro" : "claro");
  b.addEventListener("click", () => setTheme(currentTheme() === "light" ? "dark" : "light", true));
});

// ---------- helpers ----------
// Datas sempre no fuso local (toISOString() vira o dia seguinte depois das 21h no Brasil).
function parseDate(s) { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); }
function isoDate(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function today() { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function diffDays(a, b) { return Math.round((a - b) / 86400000); }
function lastDayOfMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }
function fmtMoney(n) { return (n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
function fmtPct(n) { return n === null ? "—" : `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`; }
function formatDateBR(s) {
  if (!s) return "—";
  const d = typeof s === "string" ? parseDate(s) : s;
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}
// dd/mm/aa — usada nas células da grade de Clientes, onde o espaço é curto
function formatDateCurta(s) { return formatDateBR(s).replace(/\/\d{2}(\d{2})$/, "/$1"); }
function formatDateTimeBR(s) {
  const d = new Date(s);
  return `${formatDateBR(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function grupoKey(adm, grupo) { return `${adm}|${grupo}`; }
function normalizaGrupo(g) { return String(g).trim().replace(/^0+(?=.)/, ""); }
function pct(parte, total) { return total ? (parte / total) * 100 : null; }
function userEmail() { return state.session?.user?.email || null; }

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2200);
}
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return node;
}
function emptyState(msg) { return el("div", { class: "empty-state" }, msg); }

async function fetchAllRows(build) {
  const pageSize = 1000;
  let all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < pageSize) break;
  }
  return all;
}

// ---------- regras de parcela ----------
// Parcela n vence no mês do primeiro vencimento + (n - primeira parcela acompanhada),
// no dia de vencimento do grupo (ou no dia do primeiro vencimento, se o grupo ainda não tiver dia).
function diaVencimento(venda, cob) {
  return state.grupos.get(grupoKey(venda.administradora, venda.grupo)) ?? parseDate(cob.primeiro_vencimento).getDate();
}
function vencimentoParcela(venda, cob, numero) {
  const base = parseDate(cob.primeiro_vencimento);
  const mes = new Date(base.getFullYear(), base.getMonth() + (numero - cob.primeira_parcela_numero), 1);
  const dia = Math.min(diaVencimento(venda, cob), lastDayOfMonth(mes.getFullYear(), mes.getMonth()));
  return new Date(mes.getFullYear(), mes.getMonth(), dia);
}
function gerarParcelas(venda, cob, ate) {
  const pagos = new Map([...(state.pagasAdm.get(venda.id) || []), ...(state.pagamentos.get(venda.id) || [])]);
  const hoje = today();
  const lista = [];
  for (let n = cob.primeira_parcela_numero; n < cob.primeira_parcela_numero + 400; n++) {
    if (cob.prazo && n > cob.prazo) break;
    const venc = vencimentoParcela(venda, cob, n);
    if (venc > ate && !pagos.has(n)) break;
    const pagamento = pagos.get(n) || null;
    const atraso = pagamento ? 0 : Math.max(0, diffDays(hoje, venc));
    lista.push({ numero: n, venc, pagamento, atraso, status: pagamento ? "pago" : atraso > 0 ? "atraso" : diffDays(venc, hoje) === 0 ? "hoje" : "aberto" });
  }
  return lista;
}
// Sem cobrança salva, usa a estimada pelo cadastro (valor = demais_parcelas, dia = dia do grupo).
// Só fica "sem_cobranca" quando o grupo ainda não tem dia de vencimento.
function cobrancaEstimada(venda) {
  if (!state.grupos.has(grupoKey(venda.administradora, venda.grupo))) return null;
  const s = sugestaoCobranca(venda);
  return { ...s, valor_parcela: venda.demais_parcelas ?? null, prazo: null, observacao: null, estimada: true };
}
// Situação da cota (ficha → Dados de cobrança):
//   ativa / contemplada → contam na adimplência normalmente (em dia ou em atraso)
//   quitada             → sai da adimplência e dos alertas
//   cancelada           → continua contando como INADIMPLENTE
const SITUACOES_COTA = [
  { value: "ativa", label: "Ativa" },
  { value: "contemplada", label: "Contemplada" },
  { value: "quitada", label: "Quitada" },
  { value: "cancelada", label: "Cancelada" },
];
function situacaoCota(cob) {
  if (!cob) return "ativa";
  if (cob.situacao) return cob.situacao;
  return cob.ativo === false ? "quitada" : "ativa"; // cobranças salvas antes da coluna situacao
}
// Entra no cálculo de adimplência (todas menos quitada e sem dia de vencimento)
function acompanhado(s) { return ["atraso", "em_dia", "cancelada"].includes(s.status); }
// Conta como inadimplente: em atraso ou cota cancelada
function inadimplente(s) { return s.status === "atraso" || s.status === "cancelada"; }
function calcSituacao(venda) {
  const cob = state.cobranca.get(venda.id) || cobrancaEstimada(venda);
  if (!cob) return { status: "sem_cobranca", parcelas: [], atrasadas: [] };
  const parcelas = gerarParcelas(venda, cob, addDays(today(), HORIZONTE_DIAS));
  const cota = situacaoCota(cob);
  if (cota === "quitada") return { status: "quitada", cota, cob, parcelas, atrasadas: [] };
  if (cota === "cancelada") return { status: "cancelada", cota, cob, parcelas, atrasadas: [], maxAtraso: 0 };
  const atrasadas = parcelas.filter((p) => p.status === "atraso");
  const proxima = parcelas.find((p) => p.status === "hoje" || p.status === "aberto") || null;
  return {
    status: atrasadas.length ? "atraso" : "em_dia",
    cota,
    cob,
    parcelas,
    atrasadas,
    proxima,
    maxAtraso: atrasadas.length ? Math.max(...atrasadas.map((p) => p.atraso)) : 0,
    riscoEstorno: atrasadas.some((p) => p.numero <= ESTORNO_ATE_PARCELA),
  };
}
// Parcelas que já chegam pagas do administrativo:
//  - a 1ª, paga na adesão;
//  - as antecipadas (meses antecipados do cadastro);
//  - tudo até a última parcela marcada no mapa de comissão (comissão da N caiu = cliente pagou até a N).
//    Se a venda é de parcela antecipada, essas também são antecipações (muitas vendas vêm com
//    "parcela antecipada" marcada mas sem os meses preenchidos — só a comissão diz até onde foi).
function calcPagasAdm(v) {
  const m = new Map();
  m.set(1, { pago_em: v.data_venda, origem: "adesao" });
  const meses = v.parcela_antecipada ? Number(v.meses_antecipados) || 0 : 0;
  for (let n = 2; n <= 1 + meses; n++) m.set(n, { pago_em: v.data_venda, origem: "antecipada" });
  const com = state.comissaoAte.get(v.id);
  const origemComissao = v.parcela_antecipada ? "antecipada" : "administrativo";
  if (com) for (let n = 2; n <= com.ate_parcela; n++) if (!m.has(n)) m.set(n, { pago_em: com.recebido_em, origem: origemComissao });
  return m;
}
// vencimento que uma parcela já paga no administrativo cobriu (todas menos a adesão)
function vencCoberto(v, cob, n, adm) {
  return adm && adm.origem !== "adesao" && cob ? vencimentoParcela(v, cob, n) : null;
}
function ultimaPagaAdm(v) { return Math.max(...state.pagasAdm.get(v.id).keys()); }
function pagamentoDe(v, n) { return state.pagamentos.get(v.id)?.get(n) || state.pagasAdm.get(v.id)?.get(n) || null; }
const ORIGEM_LABEL = { adesao: "Paga na adesão", antecipada: "Antecipada na venda", administrativo: "Paga — informado pelo administrativo" };

function recalcular() {
  state.pagasAdm = new Map(state.vendas.map((v) => [v.id, calcPagasAdm(v)]));
  state.situacoes = new Map(state.vendas.map((v) => [v.id, calcSituacao(v)]));
}
function sit(v) { return state.situacoes.get(v.id); }

const SITUACAO_LABEL = { atraso: "Em atraso", em_dia: "Em dia", sem_cobranca: "Grupo sem dia de vencimento", quitada: "Quitada", cancelada: "Cancelada" };
function situacaoTag(s) {
  const txt = s.status === "atraso" ? `${s.atrasadas.length} em atraso · ${s.maxAtraso}d` : SITUACAO_LABEL[s.status];
  return el("span", { class: `pv-tag ${s.status}` }, txt);
}
// etiqueta ao lado do nome para cotas que não são "ativa"
function cotaTag(s) {
  if (!s.cota || s.cota === "ativa") return null;
  return el("span", { class: `pv-cota-tag ${s.cota}` }, SITUACOES_COTA.find((o) => o.value === s.cota).label);
}
function adminBadge(adm) { return el("span", { class: `admin-badge ${adm}` }, adm); }

// ---------- auth ----------
const authScreen = document.getElementById("auth-screen");
const mainApp = document.getElementById("main-app");
const authForm = document.getElementById("auth-form");
const authError = document.getElementById("auth-error");
const authNotice = document.getElementById("auth-notice");
const authTitle = document.getElementById("auth-title");
const authSub = document.getElementById("auth-sub");
const authSubmit = document.getElementById("auth-submit");
const authToggleText = document.getElementById("auth-toggle-text");
const authToggleLink = document.getElementById("auth-toggle-link");

function setAuthMode(mode) {
  state.authMode = mode;
  authError.classList.add("hidden");
  authNotice.classList.add("hidden");
  if (mode === "login") {
    authTitle.textContent = "Entrar";
    authSub.textContent = "Pós-vendas e adimplência";
    authSubmit.textContent = "Entrar";
    authToggleText.textContent = "Ainda não tem conta?";
    authToggleLink.textContent = "Criar conta";
  } else {
    authTitle.textContent = "Criar conta";
    authSub.textContent = "Apenas e-mails autorizados têm acesso aos dados";
    authSubmit.textContent = "Criar conta";
    authToggleText.textContent = "Já tem conta?";
    authToggleLink.textContent = "Entrar";
  }
}
authToggleLink.addEventListener("click", () => setAuthMode(state.authMode === "login" ? "signup" : "login"));

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authError.classList.add("hidden");
  authNotice.classList.add("hidden");
  const email = authForm.email.value.trim();
  const password = authForm.password.value;
  authSubmit.disabled = true;
  try {
    if (state.authMode === "login") {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      if (data.session === null) {
        authNotice.textContent = "Conta criada. Verifique seu e-mail para confirmar antes de entrar.";
        authNotice.classList.remove("hidden");
      }
    }
  } catch (err) {
    authError.textContent = translateAuthError(err.message);
    authError.classList.remove("hidden");
  } finally {
    authSubmit.disabled = false;
  }
});

function translateAuthError(msg) {
  if (/invalid login credentials/i.test(msg)) return "E-mail ou senha incorretos.";
  if (/already registered/i.test(msg)) return "Este e-mail já possui conta. Tente entrar.";
  if (/password.*at least/i.test(msg)) return "A senha precisa ter pelo menos 6 caracteres.";
  return msg;
}

document.getElementById("logout-btn").addEventListener("click", () => sb.auth.signOut());

// ---------- change password ----------
const changePasswordOverlay = document.getElementById("change-password-overlay");
const changePasswordForm = document.getElementById("change-password-form");
const changePasswordError = document.getElementById("change-password-error");
const changePasswordSubmit = document.getElementById("change-password-submit");

document.getElementById("change-password-btn").addEventListener("click", () => {
  changePasswordForm.reset();
  changePasswordError.classList.add("hidden");
  changePasswordOverlay.classList.remove("hidden");
});
document.getElementById("change-password-close").addEventListener("click", () => changePasswordOverlay.classList.add("hidden"));
changePasswordOverlay.addEventListener("click", (e) => {
  if (e.target.id === "change-password-overlay") e.target.classList.add("hidden");
});
changePasswordForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  changePasswordError.classList.add("hidden");
  const password = changePasswordForm.password.value;
  if (password !== changePasswordForm.passwordConfirm.value) {
    changePasswordError.textContent = "As senhas não coincidem.";
    changePasswordError.classList.remove("hidden");
    return;
  }
  changePasswordSubmit.disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) {
      changePasswordError.textContent = error.message;
      changePasswordError.classList.remove("hidden");
      return;
    }
    changePasswordOverlay.classList.add("hidden");
    showToast("Senha alterada com sucesso.");
  } finally {
    changePasswordSubmit.disabled = false;
  }
});

sb.auth.onAuthStateChange((_event, session) => {
  const wasLogged = !!state.session;
  state.session = session;
  if (session) {
    authScreen.classList.add("hidden");
    mainApp.classList.remove("hidden");
    document.getElementById("user-email").textContent = session.user.email;
    if (!wasLogged) loadAll();
  } else {
    mainApp.classList.add("hidden");
    authScreen.classList.remove("hidden");
    setAuthMode("login");
    authForm.reset();
  }
});

// ---------- tabs ----------
const TABS = ["hoje", "clientes", "confirmacoes", "adimplencia", "lembretes", "grupos"];
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.activeTab = btn.dataset.tab;
    renderActiveTab();
  });
});
function renderActiveTab() {
  TABS.forEach((t) => document.getElementById("tab-" + t).classList.toggle("hidden", !state.hasAccess || state.activeTab !== t));
  document.getElementById("no-access").classList.toggle("hidden", state.hasAccess);
  document.getElementById("month-nav-wrap").classList.toggle("hidden", !state.hasAccess || !["clientes", "confirmacoes"].includes(state.activeTab));
  if (!state.hasAccess) return;
  renderMonthNav();
  ({ hoje: renderHoje, clientes: renderClientes, confirmacoes: renderConfirmacoes, adimplencia: renderAdimplencia, lembretes: renderLembretes, grupos: renderGrupos })[state.activeTab]();
}

// ---------- mês de produção ----------
function mesKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
function daProducao(v) { return v.data_venda.slice(0, 7) === mesKey(state.producaoMes); }
function primeiroMesProducao() {
  if (!state.vendas.length) return state.producaoMes;
  const min = state.vendas.reduce((m, v) => (v.data_venda < m ? v.data_venda : m), state.vendas[0].data_venda);
  const d = parseDate(min);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function renderMonthNav() {
  const m = state.producaoMes;
  document.getElementById("month-label").textContent = `${MONTH_NAMES[m.getMonth()]} ${m.getFullYear()}`;
  document.getElementById("prev-month").disabled = m <= primeiroMesProducao();
  document.getElementById("month-hint").textContent = state.activeTab === "confirmacoes"
    ? "Pagamentos: parcelas com baixa nesse mês"
    : "Produção: clientes vendidos no mês";
}
function mudarMes(delta) {
  const m = state.producaoMes;
  state.producaoMes = new Date(m.getFullYear(), m.getMonth() + delta, 1);
  state.clientesInicio = 2;
  renderActiveTab();
}
document.getElementById("prev-month").addEventListener("click", () => { if (!document.getElementById("prev-month").disabled) mudarMes(-1); });
document.getElementById("next-month").addEventListener("click", () => mudarMes(1));

// ---------- data loading ----------
// Modo de acesso:
//   "completo" → pós-vendas (Caio) e gestão: sistema inteiro
//   "vendedor" → só a aba Clientes, só os próprios clientes, só consulta + registrar contato
// A trava real é no banco (RLS/funções, sql/007); aqui só escondemos o que não se aplica.
function somenteLeitura() { return state.modo === "vendedor"; }
const ABAS_VENDEDOR = ["clientes", "confirmacoes", "adimplencia"];
async function descobrirModo() {
  const { data: acesso } = await sb.from("posvendas_allowed_users").select("email").limit(1);
  if (Array.isArray(acesso) && acesso.length) return { modo: "completo" };
  const { data: vend } = await sb.from("posvendas_vendedor_acesso").select("vendedor").limit(1);
  if (Array.isArray(vend) && vend.length) return { modo: "vendedor", vendedor: vend[0].vendedor };
  // "painel": diretoria (lista do financeiro) só lê os números para o painel geral do sistema
  // unificado — não aparece no menu; o banco só libera leitura (sql/010)
  if (EMBUTIDO) {
    const { data: fin } = await sb.from("allowed_users").select("email").limit(1);
    if (Array.isArray(fin) && fin.length) return { modo: "painel" };
  }
  return { modo: null };
}
function aplicarModo() {
  const vendedor = somenteLeitura();
  document.body.classList.toggle("modo-vendedor", vendedor);
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("hidden", vendedor && !ABAS_VENDEDOR.includes(b.dataset.tab)));
  document.querySelector(".sidebar-brand-title").textContent = vendedor ? "Meus clientes" : "Pós-vendas";
  document.querySelector('#tab-clientes .pv-page-head h2').textContent = vendedor ? `Meus clientes · ${state.meuVendedor}` : "Clientes";
  if (vendedor && !ABAS_VENDEDOR.includes(state.activeTab)) {
    state.activeTab = "clientes";
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === "clientes"));
  }
}
async function buscarVendas() {
  if (somenteLeitura()) {
    // só os clientes do vendedor, com os campos liberados (sem CPF, renda, documentos, crédito)
    const { data, error } = await sb.rpc("posvendas_meus_clientes");
    if (error) throw error;
    return (data || []).sort((a, b) => a.cliente.localeCompare(b.cliente, "pt-BR"));
  }
  return fetchAllRows(() => sb.from("administrativo_vendas")
    .select("id, cliente, vendedor, administradora, grupo, cota, numero_contrato, numero_contato, email, cpf, valor_venda, data_venda, data_assembleia, tipo_plano, tabela, parcelinha, parcela_antecipada, meses_antecipados, primeira_parcela, demais_parcelas")
    .order("cliente"));
}
async function loadAll() {
  const acesso = await descobrirModo();
  state.modo = acesso.modo;
  state.meuVendedor = acesso.vendedor || null;
  state.hasAccess = !!state.modo;
  if (!state.hasAccess) { renderActiveTab(); return; }
  aplicarModo();
  try {
    const [vendas, grupos, cobranca, pagamentos, lembretes, promessas] = await Promise.all([
      buscarVendas(),
      fetchAllRows(() => sb.from("posvendas_grupos").select("administradora, grupo, dia_vencimento").order("grupo")),
      fetchAllRows(() => sb.from("posvendas_cobranca").select("*").order("venda_id")),
      fetchAllRows(() => sb.from("posvendas_pagamentos").select("venda_id, numero, pago_em, valor").order("venda_id").order("numero")),
      somenteLeitura() ? Promise.resolve([]) : fetchAllRows(() => sb.from("posvendas_lembretes").select("*")
        .or(`concluido_em.is.null,concluido_em.gte.${isoDate(addDays(today(), -30))}`)
        .order("data").order("id")),
      fetchAllRows(() => sb.from("posvendas_anotacoes").select("*").eq("tipo", "promessa").is("resolvido_em", null).order("promessa_data").order("id")),
    ]);
    // O administrativo grava alguns grupos com zeros à esquerda ("000540") e outros sem ("540"):
    // aqui tudo vira o mesmo grupo, sem zeros.
    vendas.forEach((v) => { if (v.grupo) v.grupo = normalizaGrupo(v.grupo); });
    state.vendas = vendas;
    state.grupos = new Map(grupos.map((g) => [grupoKey(g.administradora, normalizaGrupo(g.grupo)), g.dia_vencimento]));
    state.cobranca = new Map(cobranca.map((c) => [c.venda_id, c]));
    state.pagamentos = new Map();
    pagamentos.forEach((p) => {
      if (!state.pagamentos.has(p.venda_id)) state.pagamentos.set(p.venda_id, new Map());
      state.pagamentos.get(p.venda_id).set(p.numero, p);
    });
    state.lembretes = lembretes;
    ordenarLembretes();
    state.promessas = promessas;
    await Promise.all([loadLances(), loadPagasAdministrativo(), loadControle(), loadVendedoresAcesso()]);
    recalcular();
    populateFilterOptions();
    renderActiveTab();
    if (state.fichaId) renderFicha();
    marcarDadosProntos();
    avisarSistema({ tipo: "pronto" });
  } catch (err) {
    showToast("Erro ao carregar os dados: " + err.message);
  }
}
async function loadLances() {
  state.lances = new Map();
  try {
    const rows = await fetchAllRows(() => sb.from("posvendas_lances").select("venda_id, numero, feito_em").order("venda_id").order("numero"));
    rows.forEach((l) => {
      if (!state.lances.has(l.venda_id)) state.lances.set(l.venda_id, new Map());
      state.lances.get(l.venda_id).set(l.numero, l);
    });
    state.lancesOk = true;
  } catch (err) {
    state.lancesOk = false; // tabela ainda não criada: a grade mostra os checkboxes de lance desativados
  }
}
// Quem é vendedor (para mostrar o nome no histórico) e os contatos que eles registraram nos últimos 7 dias.
const DIAS_CONTATOS_VENDEDORES = 7;
async function loadVendedoresAcesso() {
  state.vendedoresPorEmail = new Map();
  state.contatosVendedores = [];
  if (somenteLeitura()) return;
  try {
    const { data, error } = await sb.from("posvendas_vendedor_acesso").select("email, vendedor");
    if (error) throw error;
    state.vendedoresPorEmail = new Map((data || []).map((r) => [r.email.toLowerCase(), r.vendedor]));
    if (!state.vendedoresPorEmail.size) return;
    const desde = addDays(today(), -DIAS_CONTATOS_VENDEDORES).toISOString();
    const contatos = await fetchAllRows(() => sb.from("posvendas_anotacoes").select("*")
      .eq("tipo", "contato").gte("created_at", desde).order("created_at", { ascending: false }).order("id"));
    state.contatosVendedores = contatos.filter((a) => state.vendedoresPorEmail.has((a.created_by || "").toLowerCase()));
  } catch (err) {
    // tabela de vendedores ainda não criada: segue sem os nomes
  }
}
// Nome da equipe interna no histórico (no lugar do e-mail)
const NOMES_EQUIPE = {
  "infinitysolucoes.posvenda@gmail.com": "Caio Paulino",
  "profissionalrailton@gmail.com": "Railton",
  "maria.aline.multi@gmail.com": "Maria Aline",
  "infinityadm.multi@gmail.com": "Leidy Moura",
};
// "Felipe Cavalcante (vendedor)" para quem é vendedor; nome da equipe interna; e-mail para os demais
function autorAnotacao(email) {
  if (!email) return "";
  const interno = NOMES_EQUIPE[email.toLowerCase()];
  if (interno) return interno;
  const nome = state.vendedoresPorEmail.get(email.toLowerCase());
  if (nome) return el("span", { class: "pv-autor-vendedor" }, `${nome} · vendedor`);
  if (somenteLeitura() && email.toLowerCase() === (userEmail() || "").toLowerCase()) return "você";
  return email;
}
async function loadControle() {
  try {
    const rows = await fetchAllRows(() => sb.from("posvendas_controle").select("venda_id, feito_em").order("venda_id"));
    state.controle = new Map(rows.map((r) => [r.venda_id, r]));
    state.controleOk = true;
  } catch (err) {
    state.controle = new Map();
    state.controleOk = false; // tabela ainda não criada: a caixinha aparece desativada
  }
}
async function toggleControle(v, box) {
  const marcar = box.checked;
  box.disabled = true;
  const row = { venda_id: v.id, feito_em: isoDate(today()), created_by: userEmail() };
  const { error } = marcar
    ? await sb.from("posvendas_controle").upsert(row)
    : await sb.from("posvendas_controle").delete().eq("venda_id", v.id);
  box.disabled = false;
  if (error) { box.checked = !marcar; showToast("Erro ao salvar: " + error.message); return; }
  if (marcar) state.controle.set(v.id, row); else state.controle.delete(v.id);
  // com o filtro de controle ativo, o cliente sai/entra da lista
  if (state.filters.clientes.controle) renderClientes();
  else box.title = marcar ? `Primeiro contato feito em ${formatDateBR(row.feito_em)}` : "Marcar primeiro contato feito";
}
async function loadPagasAdministrativo() {
  const { data, error } = await sb.rpc("posvendas_pagas_administrativo");
  // sem a função no banco, segue só com adesão + meses antecipados do cadastro
  state.comissaoAte = new Map(error ? [] : (data || []).map((r) => [r.venda_id, r]));
}
function refreshViews() {
  recalcular();
  renderActiveTab();
  if (state.fichaId) renderFicha();
}

function uniqueSorted(values) { return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR")); }
function fillSelect(select, values, firstLabel) {
  const current = select.value;
  select.innerHTML = "";
  select.appendChild(el("option", { value: "" }, firstLabel));
  values.forEach((v) => select.appendChild(el("option", { value: v }, v)));
  if (values.includes(current)) select.value = current;
}
function populateFilterOptions() {
  const adms = uniqueSorted(state.vendas.map((v) => v.administradora));
  const vendedores = uniqueSorted(state.vendas.map((v) => v.vendedor));
  fillSelect(document.getElementById("cli-adm"), adms, "Todas as administradoras");
  fillSelect(document.getElementById("adi-adm"), adms, "Todas as administradoras");
  fillSelect(document.getElementById("conf-adm"), adms, "Todas as administradoras");
  fillSelect(document.getElementById("cli-vendedor"), vendedores, "Todos os vendedores");
  fillSelect(document.getElementById("conf-vendedor"), vendedores, "Todos os vendedores");
  fillSelect(document.getElementById("adi-vendedor"), vendedores, "Todos os vendedores");
  const lembreteCliente = document.getElementById("lembrete-cliente");
  const cur = lembreteCliente.value;
  lembreteCliente.innerHTML = "";
  lembreteCliente.appendChild(el("option", { value: "" }, "Sem vínculo com um cliente"));
  state.vendas.forEach((v) => lembreteCliente.appendChild(el("option", { value: v.id }, `${v.cliente} — ${v.administradora} ${v.grupo || ""}/${v.cota || ""}`)));
  lembreteCliente.value = cur;
}

// ---------- linhas de lista reutilizáveis ----------
function clienteRow(v, detalhe, extra = []) {
  return el("div", { class: "pend-client-row pv-row" }, [
    el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => openFicha(v.id) }, v.cliente),
    adminBadge(v.administradora),
    el("span", { class: "pend-client-missing" }, detalhe),
    ...extra,
  ]);
}
function vendaById(id) { return state.vendas.find((v) => v.id === id); }

// ---------- HOJE ----------
function renderHoje() {
  const hoje = today();
  document.getElementById("hoje-data").textContent = formatDateBR(hoje);
  const acompanhados = state.vendas.filter((v) => acompanhado(sit(v)));
  const inadimplentes = acompanhados.filter((v) => inadimplente(sit(v)));
  // cotas canceladas não entram em "em atraso" nem em "vencem": só pesam na adimplência
  const ativos = acompanhados.filter((v) => sit(v).status !== "cancelada");
  const atrasados = ativos.filter((v) => sit(v).status === "atraso");
  const lembretesHoje = state.lembretes.filter((l) => !l.concluido_em && parseDate(l.data) <= hoje);
  const proximos = [];
  ativos.forEach((v) => sit(v).parcelas.forEach((p) => {
    if (p.pagamento) return;
    const d = diffDays(p.venc, hoje);
    if (d >= 0 && d <= DIAS_PROXIMOS) proximos.push({ v, p, d });
  }));
  proximos.sort((a, b) => a.d - b.d);

  document.getElementById("hoje-sum-atraso").textContent = atrasados.length;
  document.getElementById("hoje-sum-hoje").textContent = proximos.filter((x) => x.d === 0).length;
  document.getElementById("hoje-sum-lembretes").textContent = lembretesHoje.length;
  document.getElementById("hoje-sum-adimp").textContent = fmtPct(pct(acompanhados.length - inadimplentes.length, acompanhados.length));

  const baixaBtn = (v, p) => el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => darBaixa(v, p.numero, isoDate(today())) }, `Baixa ${p.numero}ª hoje`);
  // mesma marcação da aba Clientes (posvendas_lances), para a parcela que está vencendo
  const lanceCheck = (v, p, depois) => {
    const lance = state.lances.get(v.id)?.get(p.numero);
    const box = el("input", {
      type: "checkbox", class: "com-check",
      disabled: state.lancesOk ? null : "disabled",
      title: !state.lancesOk ? "Oferta de lance ainda não disponível" : lance ? `Lance ofertado em ${formatDateBR(lance.feito_em)}` : `Marcar oferta de lance da ${p.numero}ª parcela`,
    });
    box.checked = !!lance;
    box.addEventListener("change", async () => { await toggleLance(v, p.numero, box); if (depois) depois(); });
    return el("label", { class: "pv-lance-fila" }, [box, "Lance ofertado"]);
  };

  fillList("hoje-proximos", proximos, "Nada vencendo nos próximos dias.", ({ v, p, d }) =>
    clienteRow(v, `${p.numero}ª parcela · Vence ${d === 0 ? "hoje" : d === 1 ? "amanhã" : "em " + d + " dias"} (${formatDateBR(p.venc)}) · ${fmtMoney(Number(sit(v).cob.valor_parcela))}`,
      [lanceCheck(v, p), baixaBtn(v, p)]));
  // Ofertas de lance: clientes em dia com a parcela que vence NESTE MÊS já paga e o lance dessa
  // parcela ainda não ofertado. Marcou "Lance ofertado" → sai do quadro.
  const mesAtual = isoDate(hoje).slice(0, 7);
  const paraLance = [];
  ativos.forEach((v) => {
    const st = sit(v);
    if (st.status !== "em_dia" || st.cota === "contemplada") return;
    const doMes = st.parcelas.filter((p) => isoDate(p.venc).slice(0, 7) === mesAtual);
    if (!doMes.length || doMes.some((p) => !p.pagamento)) return;
    const p = doMes[doMes.length - 1];
    if (state.lances.get(v.id)?.has(p.numero)) return;
    paraLance.push({ v, p });
  });
  paraLance.sort((a, b) => a.p.venc - b.p.venc || a.v.cliente.localeCompare(b.v.cliente));
  // Antecipados: parcela que vence hoje ou nos próximos DIAS_PROXIMOS dias (mesma janela de "Vencem hoje e nos
  // próximos dias") e que já está paga (antecipada) com o lance ainda não ofertado → já dá para preparar a oferta.
  const jaNaLista = new Set(paraLance.map((x) => x.v.id));
  const antecipados = [];
  ativos.forEach((v) => {
    const st = sit(v);
    if (jaNaLista.has(v.id) || st.status !== "em_dia" || st.cota === "contemplada") return;
    // quem antecipou tem a cobrança começando depois das parcelas antecipadas (ex.: 1ª acompanhada = 9ª): as
    // anteriores (2ª até a anterior à 1ª acompanhada) já estão pagas e caem nas assembleias dos meses de antes
    const pn = Number(st.cob.primeira_parcela_numero) || 2;
    const cobertas = [];
    for (let n = 2; n < pn; n++) cobertas.push({ numero: n, venc: vencimentoParcela(v, st.cob, n), pagamento: pagamentoDe(v, n) || { origem: "antecipada" } });
    const p = [...cobertas, ...st.parcelas].find((x) => { const d = diffDays(x.venc, hoje); return d >= 0 && d <= DIAS_PROXIMOS && x.pagamento && !state.lances.get(v.id)?.has(x.numero); });
    if (!p) return;
    antecipados.push({ v, p, antecipada: true });
  });
  antecipados.sort((a, b) => a.p.venc - b.p.venc || a.v.cliente.localeCompare(b.v.cliente));
  const nL = paraLance.length, nA = antecipados.length;
  document.getElementById("hoje-lances-total").textContent = nL || nA
    ? [nL ? `${nL} para ofertar` : null, nA ? `${nA} antecipado${nA === 1 ? "" : "s"} chegando` : null].filter(Boolean).join(" · ") : "Tudo ofertado";
  fillList("hoje-lances", [...paraLance, ...antecipados], "Nenhum cliente aguardando oferta de lance neste mês.", ({ v, p, antecipada }) =>
    clienteRow(v, antecipada
      ? `Grupo ${v.grupo || "—"}/${v.cota || "—"} · ${p.numero}ª parcela já paga (antecipada) · vence ${formatDateBR(p.venc)}`
      : `Grupo ${v.grupo || "—"}/${v.cota || "—"} · ${p.numero}ª parcela paga${p.pagamento.pago_em ? " em " + formatDateBR(p.pagamento.pago_em) : ""}`,
      [antecipada ? el("span", { class: "pv-tag-antecipada", title: "Parcela que vence nos próximos dias já paga: lance próximo de ser ofertado" }, "⏩ Antecipada") : null, lanceCheck(v, p, renderHoje)].filter(Boolean)));
  fillList("hoje-lembretes", lembretesHoje, "Nenhum lembrete para hoje.", (l) => lembreteRow(l));
  fillList("hoje-contatos", state.contatosVendedores, "Nenhum contato registrado pelos vendedores nos últimos 7 dias.", (a) => {
    const v = vendaById(a.venda_id);
    if (!v) return null;
    return el("div", { class: "pend-client-row pv-row" }, [
      el("span", { class: "pv-lembrete-data" }, formatDateTimeBR(a.created_at)),
      el("span", { class: "pv-lembrete-cliente" }, [el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => openFicha(v.id) }, v.cliente)]),
      el("div", { class: "pv-lembrete-txt" }, [
        el("div", { class: "pv-autor-vendedor" }, state.vendedoresPorEmail.get((a.created_by || "").toLowerCase())),
        el("div", {}, a.texto),
      ]),
    ]);
  });
}
function fillList(id, items, emptyMsg, render) {
  const box = document.getElementById(id);
  box.innerHTML = "";
  const nodes = items.map(render).filter(Boolean);
  if (!nodes.length) box.appendChild(emptyState(emptyMsg));
  else nodes.forEach((n) => box.appendChild(n));
}

// ---------- CLIENTES ----------
// ordem escolhida fica lembrada neste navegador (só conveniência)
document.getElementById("cli-ordem").value = state.filters.clientes.ordem;
["cli-search", "cli-adm", "cli-vendedor", "cli-situacao", "cli-controle", "cli-tipo", "cli-ordem"].forEach((id) => {
  document.getElementById(id).addEventListener(id === "cli-search" ? "input" : "change", () => {
    state.filters.clientes = {
      search: document.getElementById("cli-search").value,
      adm: document.getElementById("cli-adm").value,
      vendedor: document.getElementById("cli-vendedor").value,
      situacao: document.getElementById("cli-situacao").value,
      controle: document.getElementById("cli-controle").value,
      tipo: document.getElementById("cli-tipo").value,
      ordem: document.getElementById("cli-ordem").value,
    };
    if (id === "cli-ordem") { try { localStorage.setItem(ORDEM_CLIENTES_KEY, state.filters.clientes.ordem); } catch (e) { /* sem armazenamento */ } }
    renderClientes();
  });
});
function renderClientes() {
  const { search, adm, vendedor, situacao, controle, tipo, ordem } = state.filters.clientes;
  const q = search.trim().toLowerCase();
  const doMes = state.vendas.filter(daProducao);
  const list = doMes.filter((v) => {
    if (adm && v.administradora !== adm) return false;
    if (vendedor && v.vendedor !== vendedor) return false;
    if (situacao === "contemplada" ? sit(v).cota !== "contemplada" : situacao && sit(v).status !== situacao) return false;
    if (controle === "feito" && !state.controle.has(v.id)) return false;
    if (controle === "pendente" && state.controle.has(v.id)) return false;
    // tipo da venda: Parcelinha (flag ou tabela) x Adesão (todas as outras)
    if (tipo === "parcelinha" && !ehParcelinha(v)) return false;
    if (tipo === "adesao" && ehParcelinha(v)) return false;
    if (q && !`${v.cliente} ${v.numero_contrato || ""} ${v.grupo || ""} ${v.cota || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  // ordem escolhida no "Ordenar por":
  //   vencimento → dia de vencimento (VENC do grupo); sem dia de vencimento no final
  //   assembleia → data da primeira assembleia, da mais antiga para a mais nova; sem data no final
  // empate: por nome. Cotas canceladas sempre por último.
  const diaDe = (v) => state.grupos.get(grupoKey(v.administradora, v.grupo)) ?? 99;
  const assembleiaDe = (v) => v.data_assembleia || "9999-12-31";
  const cancelada = (v) => (sit(v).status === "cancelada" ? 1 : 0);
  const porOrdem = ordem === "assembleia"
    ? (a, b) => assembleiaDe(a).localeCompare(assembleiaDe(b))
    : (a, b) => diaDe(a) - diaDe(b);
  list.sort((a, b) => cancelada(a) - cancelada(b) || porOrdem(a, b) || a.cliente.localeCompare(b.cliente, "pt-BR"));
  document.getElementById("clientes-count").textContent = list.length === doMes.length
    ? `${doMes.length} cliente${doMes.length === 1 ? "" : "s"} na produção`
    : `${list.length} de ${doMes.length} clientes na produção`;

  // Grade no formato da planilha: cliente – VENC, grupo/cota, e para cada parcela a baixa + oferta de lance.
  const inicio = state.clientesInicio;
  const numeros = Array.from({ length: CLIENTES_COLUNAS }, (_, i) => inicio + i);
  document.getElementById("cli-col-label").textContent = `${numeros[0]}ª a ${numeros[numeros.length - 1]}ª`;
  document.getElementById("cli-prev").disabled = inicio <= 2;
  const thead = document.getElementById("clientes-thead");
  thead.innerHTML = "";
  thead.appendChild(el("tr", {}, [
    el("th", {}, "Cliente"), el("th", {}, "Grupo/cota"), el("th", {}, "Parcela"),
    ...numeros.flatMap((n) => [el("th", { class: "pv-grid-parc" }, `${n}ª`), el("th", { class: "pv-grid-lance" }, "Lance")]),
    somenteLeitura() ? null : el("th", { class: "pv-grid-controle" }, "Controle feito"),
  ]));

  const tbody = document.getElementById("clientes-tbody");
  tbody.innerHTML = "";
  if (!list.length) {
    tbody.appendChild(el("tr", {}, [el("td", { colspan: String((somenteLeitura() ? 3 : 4) + CLIENTES_COLUNAS * 2) }, [emptyState(doMes.length ? "Nenhum cliente com os filtros atuais." : "Nenhuma venda nesse mês.")])]));
    return;
  }
  const hoje = today();
  list.forEach((v) => {
    const s = sit(v);
    const tr = el("tr", {}, [
      el("td", { class: "pv-grid-nome" }, [
        el("div", { class: "pv-nome-linha" }, [
          el("span", { class: `pv-adimp ${s.status}`, title: adimplenciaTitulo(s), "aria-label": adimplenciaTitulo(s) }),
          el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => openFicha(v.id) }, v.cliente),
          cotaTag(s),
        ]),
        el("div", { class: "pv-muted" }, [adminBadge(v.administradora), ` ${v.vendedor}`]),
      ]),
      el("td", { class: "pv-strong pv-nowrap" }, `${v.grupo || "—"}/${v.cota || "—"}`),
      el("td", { class: "pv-nowrap" }, (s.cob?.valor_parcela ?? v.demais_parcelas) != null ? fmtMoney(Number(s.cob?.valor_parcela ?? v.demais_parcelas)) : "—"),
    ]);
    numeros.forEach((n) => {
      tr.appendChild(el("td", { class: "pv-grid-parc" }, [parcelaCelula(v, s, n, hoje)]));
      const lance = state.lances.get(v.id)?.get(n);
      const box = el("input", {
        type: "checkbox",
        class: "com-check",
        disabled: state.lancesOk && s.cob && !somenteLeitura() ? null : "disabled",
        title: !state.lancesOk ? "Oferta de lance ainda não disponível" : lance ? `Lance ofertado em ${formatDateBR(lance.feito_em)}` : somenteLeitura() ? `Lance da ${n}ª parcela ainda não ofertado` : `Marcar oferta de lance da ${n}ª parcela`,
        "aria-label": `Oferta de lance da ${n}ª parcela de ${v.cliente}`,
      });
      box.checked = !!lance;
      box.addEventListener("change", () => toggleLance(v, n, box));
      tr.appendChild(el("td", { class: "pv-grid-lance" }, [box]));
    });
    // Controle feito: primeiro contato do pós-vendas com o cliente (não aparece para o vendedor)
    if (somenteLeitura()) { tbody.appendChild(tr); return; }
    const ctrl = state.controle.get(v.id);
    const ctrlBox = el("input", {
      type: "checkbox",
      class: "com-check",
      disabled: state.controleOk ? null : "disabled",
      title: !state.controleOk ? "Controle ainda não disponível" : ctrl ? `Primeiro contato feito em ${formatDateBR(ctrl.feito_em)}` : "Marcar primeiro contato feito",
      "aria-label": `Controle feito de ${v.cliente}`,
    });
    ctrlBox.checked = !!ctrl;
    ctrlBox.addEventListener("change", () => toggleControle(v, ctrlBox));
    tr.appendChild(el("td", { class: "pv-grid-controle" }, [ctrlBox]));
    tbody.appendChild(tr);
  });
}

const CLIENTES_COLUNAS = 4;
document.getElementById("cli-prev").addEventListener("click", () => {
  state.clientesInicio = Math.max(2, state.clientesInicio - CLIENTES_COLUNAS);
  renderClientes();
});
document.getElementById("cli-next").addEventListener("click", () => {
  state.clientesInicio += CLIENTES_COLUNAS;
  renderClientes();
});

function adimplenciaTitulo(s) {
  if (s.status === "em_dia") return "Adimplente";
  if (s.status === "atraso") return `Inadimplente — ${s.atrasadas.length} parcela${s.atrasadas.length > 1 ? "s" : ""} em atraso, ${s.maxAtraso} dia${s.maxAtraso > 1 ? "s" : ""}`;
  if (s.status === "cancelada") return "Inadimplente — cota cancelada";
  if (s.status === "quitada") return "Cota quitada — fora da adimplência";
  return SITUACAO_LABEL[s.status];
}

function parcelaCelula(v, s, n, hoje) {
  const cob = s.cob;
  const pago = state.pagamentos.get(v.id)?.get(n);
  const adm = state.pagasAdm.get(v.id)?.get(n);
  if (!pago && adm) {
    // já chega paga do administrativo: não precisa de baixa, só da oferta de lance
    const txt = { adesao: "Adesão", antecipada: "Antecipada", administrativo: "Paga" }[adm.origem];
    const marca = [txt, el("span", { class: "pv-ic ok" }, "✓")];
    // mostra embaixo o vencimento que essa parcela cobriu (antecipada ou paga no administrativo)
    const vencOriginal = vencCoberto(v, cob, n, adm);
    if (vencOriginal) {
      return el("span", { class: "pv-cell pago adm pv-cell-sub", title: `${ORIGEM_LABEL[adm.origem]} — cobriu o vencimento de ${formatDateBR(vencOriginal)}` }, [
        el("span", { class: "pv-cell-linha" }, marca),
        el("span", { class: "pv-cell-venc" }, `Venc. ${formatDateCurta(vencOriginal)}`),
      ]);
    }
    return el("span", { class: "pv-cell pago adm", title: ORIGEM_LABEL[adm.origem] }, marca);
  }
  if (!cob) return el("span", { class: "pv-cell na", title: "Grupo sem dia de vencimento" }, "—");
  if (!pago && n < cob.primeira_parcela_numero) return el("span", { class: "pv-cell na", title: "Antes da primeira parcela acompanhada" }, "—");
  if (cob.prazo && n > cob.prazo) return el("span", { class: "pv-cell na", title: "Fora do prazo do plano" }, "—");
  const venc = vencimentoParcela(v, cob, n);
  let cls, conteudo, title;
  if (pago) {
    cls = "pago"; conteudo = [formatDateCurta(pago.pago_em), el("span", { class: "pv-ic ok" }, "✓")];
    title = `Paga em ${formatDateBR(pago.pago_em)} · vencimento ${formatDateBR(venc)}`;
  } else if (s.status === "quitada" || s.status === "cancelada") {
    cls = "na"; conteudo = "—"; title = `Cota ${s.status}`;
  } else if (venc < hoje) {
    cls = "atraso"; conteudo = ["NÃO PAGOU", el("span", { class: "pv-ic x" }, "✕")];
    title = `Venceu em ${formatDateBR(venc)} · ${diffDays(hoje, venc)} dias de atraso`;
  } else {
    const d = diffDays(venc, hoje);
    cls = d === 0 ? "hoje" : "aberto"; conteudo = d === 0 ? "Vence hoje" : `Vence ${formatDateBR(venc).slice(0, 5)}`;
    title = `Vence em ${formatDateBR(venc)}`;
  }
  if (cls === "na") return el("span", { class: "pv-cell na", title }, conteudo);
  if (somenteLeitura()) return el("span", { class: `pv-cell ${cls}`, title }, conteudo);
  return el("button", { type: "button", class: `pv-cell ${cls}`, title: title + " — clique para " + (pago ? "alterar" : "dar baixa"), onclick: () => openBaixa(v, n) }, conteudo);
}

async function toggleLance(v, n, box) {
  const marcar = box.checked;
  box.disabled = true;
  let error;
  const row = { venda_id: v.id, numero: n, feito_em: isoDate(today()), created_by: userEmail() };
  if (marcar) ({ error } = await sb.from("posvendas_lances").upsert(row));
  else ({ error } = await sb.from("posvendas_lances").delete().eq("venda_id", v.id).eq("numero", n));
  box.disabled = false;
  if (error) { box.checked = !marcar; showToast("Erro ao salvar: " + error.message); return; }
  if (!state.lances.has(v.id)) state.lances.set(v.id, new Map());
  if (marcar) state.lances.get(v.id).set(n, row); else state.lances.get(v.id).delete(n);
  box.title = marcar ? `Lance ofertado em ${formatDateBR(row.feito_em)}` : `Marcar oferta de lance da ${n}ª parcela`;
}

// ---------- modal de baixa (data escolhida) ----------
const baixaOverlay = document.getElementById("baixa-overlay");
const baixaForm = document.getElementById("baixa-form");
let baixaAlvo = null;
function openBaixa(v, n) {
  baixaAlvo = { v, n };
  const pago = state.pagamentos.get(v.id)?.get(n);
  const s = sit(v);
  document.getElementById("baixa-title").textContent = `${pago ? "Baixa da" : "Dar baixa na"} ${n}ª parcela`;
  document.getElementById("baixa-sub").textContent = `${v.cliente} · Vence ${formatDateBR(vencimentoParcela(v, s.cob, n))}` +
    (s.cob.valor_parcela ? ` · ${fmtMoney(Number(s.cob.valor_parcela))}` : "");
  baixaForm.pago_em.value = pago ? pago.pago_em : isoDate(today());
  document.getElementById("baixa-desfazer").classList.toggle("hidden", !pago);
  baixaOverlay.classList.remove("hidden");
  baixaForm.pago_em.focus();
}
function closeBaixa() { baixaOverlay.classList.add("hidden"); baixaAlvo = null; }
document.getElementById("baixa-close").addEventListener("click", closeBaixa);
baixaOverlay.addEventListener("click", (e) => { if (e.target.id === "baixa-overlay") closeBaixa(); });
baixaForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!baixaAlvo) return;
  const { v, n } = baixaAlvo;
  const btn = document.getElementById("baixa-salvar");
  btn.disabled = true;
  try { await darBaixa(v, n, baixaForm.pago_em.value); } finally { btn.disabled = false; }
  closeBaixa();
});
document.getElementById("baixa-desfazer").addEventListener("click", async () => {
  if (!baixaAlvo) return;
  const { v, n } = baixaAlvo;
  closeBaixa();
  await desfazerBaixa(v, n);
});

// ---------- CONFIRMAÇÕES ----------
// Igual ao mapa de comissão do administrativo, mas para as baixas: só entra venda com pelo menos
// uma parcela paga, e cada coluna mostra se aquela parcela já teve baixa.
const CONF_PARCELAS_MIN = 8;
["conf-search", "conf-adm", "conf-vendedor", "conf-comissao", "conf-tipo"].forEach((id) => {
  document.getElementById(id).addEventListener(id === "conf-search" ? "input" : "change", () => {
    state.filters.confirmacoes = {
      search: document.getElementById("conf-search").value,
      adm: document.getElementById("conf-adm").value,
      vendedor: document.getElementById("conf-vendedor").value,
      comissao: document.getElementById("conf-comissao").value,
      tipo: document.getElementById("conf-tipo").value,
    };
    renderConfirmacoes();
  });
});
// Confirmações = pagamentos do mês: a venda entra no mês em que a parcela foi PAGA (data da baixa),
// não no mês da venda. Ex.: venda de julho com parcela paga em setembro aparece em setembro.
function pagasNoMes(v) {
  const mes = mesKey(state.producaoMes);
  return [...(state.pagamentos.get(v.id) || new Map()).values()].filter((p) => p.pago_em.slice(0, 7) === mes);
}
// Comissão do pós-vendas: só algumas parcelas pagas entram.
//   Parcelinha → até a 8ª parcela · Âncora → 2ª e 3ª parcelas · Embracon Estendido/Select até 15/12 → as do mapa · demais → não entram
// (a 1ª já chega paga do administrativo, então a cobrança do pós começa na 2ª)
// Parcelinha segue o mesmo critério do mapa de comissão do administrativo (flag ou tabela "parcelinha").
function ehParcelinha(v) {
  const t = (v.tabela || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return !!v.parcelinha || t.includes("parcelinha");
}
// Embracon Estendido / Select vendidos até 15/12/2026 sem antecipar: as parcelas que o mapa de comissão paga
// (Estendido 2ª–6ª · Select 2ª, 3ª, 4ª e 8ª) são cobradas pelo pós-vendas → entram. As embutidas (antecipadas) não.
const PV_EMBRACON_ANTIGA = { estendido: [2, 3, 4, 5, 6], select: [2, 3, 4, 8] };
function parcelaComissionada(v, numero) {
  if (ehParcelinha(v)) return numero <= 8;
  if (v.administradora === "Âncora") return numero === 2 || numero === 3;
  if (v.administradora === "Embracon" && v.data_venda && String(v.data_venda).slice(0, 10) < "2026-12-16") {
    const t = (v.tabela || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    const lista = t.includes("select") ? PV_EMBRACON_ANTIGA.select : t.includes("estendid") ? PV_EMBRACON_ANTIGA.estendido : null;
    const emb = v.parcela_antecipada ? Math.max(0, Math.round(Number(v.meses_antecipados) || 0)) : 0;
    return !!lista && lista.includes(numero) && numero > 1 + emb;
  }
  return false;
}
// parcelas pagas no mês que entram no filtro de comissão escolhido ("" = todas)
function pagasConsideradas(v) {
  const filtro = state.filters.confirmacoes.comissao;
  return pagasNoMes(v).filter((p) => !filtro || (filtro === "comissionadas") === parcelaComissionada(v, p.numero));
}
function valorPagamento(v, p) {
  // baixas antigas podem ter ficado sem valor gravado: usa o valor da parcela do cadastro
  return Number(p.valor ?? sit(v).cob?.valor_parcela ?? v.demais_parcelas) || 0;
}
function renderConfirmacoes() {
  const comBaixa = state.vendas.filter((v) => pagasConsideradas(v).length);
  const { search, adm, vendedor, tipo } = state.filters.confirmacoes;
  const q = search.trim().toLowerCase();
  const list = comBaixa.filter((v) => {
    if (adm && v.administradora !== adm) return false;
    if (vendedor && v.vendedor !== vendedor) return false;
    if (tipo === "parcelinha" && !ehParcelinha(v)) return false;
    if (tipo === "normal" && ehParcelinha(v)) return false;
    if (q && !`${v.cliente} ${v.numero_contrato || ""} ${v.grupo || ""} ${v.cota || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  // pagamento mais recente do mês primeiro
  const ultimaBaixa = (v) => pagasNoMes(v).reduce((m, p) => (p.pago_em > m ? p.pago_em : m), "");
  list.sort((a, b) => ultimaBaixa(b).localeCompare(ultimaBaixa(a)) || a.cliente.localeCompare(b.cliente, "pt-BR"));

  let parcelas = 0, deOutrosMeses = 0;
  list.forEach((v) => {
    parcelas += pagasConsideradas(v).length;
    if (!daProducao(v)) deOutrosMeses++;
  });
  document.getElementById("conf-sum-vendas").textContent = list.length;
  document.getElementById("conf-sum-parcelas").textContent = parcelas;
  // crédito (produção) dos clientes que pagaram no mês, uma vez por cliente
  document.getElementById("conf-sum-valor").textContent = fmtMoney(somaCredito(list));
  document.getElementById("conf-sum-mes").textContent = deOutrosMeses;

  const colunas = Math.max(CONF_PARCELAS_MIN, ...list.map((v) => Math.max(...state.pagamentos.get(v.id).keys())));
  const thead = document.getElementById("conf-thead");
  thead.innerHTML = "";
  thead.appendChild(el("tr", {}, [
    el("th", {}, "Cliente"), el("th", {}, "Administradora"), el("th", {}, "Contrato"), el("th", {}, "Grupo"), el("th", {}, "Cota"),
    ...Array.from({ length: colunas }, (_, i) => el("th", { class: "com-p" }, `${i + 1}ª`)),
    el("th", { class: "com-p" }, "Pagas"),
  ]));

  const tbody = document.getElementById("conf-tbody");
  tbody.innerHTML = "";
  if (!list.length) {
    tbody.appendChild(el("tr", {}, [el("td", { colspan: String(6 + colunas), class: "empty-state" },
      comBaixa.length ? "Nenhuma venda com os filtros atuais." : "Nenhuma parcela paga nesse mês. Os clientes aparecem aqui assim que uma parcela receber baixa com data desse mês.")]));
    return;
  }
  list.forEach((v) => {
    const pagos = state.pagamentos.get(v.id);
    const s = sit(v);
    const primeira = s.cob?.primeira_parcela_numero ?? 1;
    const hoje = today();
    const tr = el("tr", {}, [
      el("td", { class: "com-cliente" }, [
        el("div", { class: "com-cliente-nome" }, [
          el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => openFicha(v.id) }, v.cliente),
          ehParcelinha(v) ? el("span", { class: "com-tag-parcelinha" }, "Parcelinha") : null,
          cotaTag(s),
          !somenteLeitura() && pagasNoMes(v).some((p) => parcelaComissionada(v, p.numero))
            ? el("span", { class: "pv-tag-comissao", title: "Tem parcela paga no mês que entra na comissão do pós-vendas" }, "Comissão PV") : null,
        ]),
        el("div", { class: "com-cliente-sub" }, `Venda em ${formatDateBR(v.data_venda)} · ${v.vendedor}`),
      ]),
      el("td", {}, [adminBadge(v.administradora)]),
      el("td", {}, v.numero_contrato || "—"),
      el("td", {}, v.grupo || "—"),
      el("td", {}, v.cota || "—"),
    ]);
    for (let n = 1; n <= colunas; n++) {
      const pago = pagos.get(n);
      const adm = state.pagasAdm.get(v.id)?.get(n);
      if (!pago && adm) {
        const vencOriginal = vencCoberto(v, s.cob, n, adm);
        const box = el("input", { type: "checkbox", class: "com-check pv-check-adm", disabled: "disabled", title: ORIGEM_LABEL[adm.origem] + (vencOriginal ? ` — cobriu o vencimento de ${formatDateBR(vencOriginal)}` : ""), "aria-label": `Parcela ${n} de ${v.cliente}` });
        box.checked = true;
        tr.appendChild(el("td", { class: "com-p" }, [box]));
        continue;
      }
      if (!pago && n < primeira) {
        tr.appendChild(el("td", { class: "com-p com-na", title: n === 1 ? "Paga na adesão" : "Antes da primeira parcela acompanhada" }, "—"));
        continue;
      }
      if (!pago && s.cob?.prazo && n > s.cob.prazo) {
        tr.appendChild(el("td", { class: "com-p com-na", title: "Fora do prazo do plano" }, "—"));
        continue;
      }
      // Só a parcela com baixa tem caixinha (marcada). As demais não podem ser marcadas aqui:
      // a baixa é dada na aba Clientes ou na ficha.
      if (!pago) {
        const venc = s.cob ? vencimentoParcela(v, s.cob, n) : null;
        const atrasada = venc && venc < hoje;
        tr.appendChild(el("td", { class: "com-p" }, [el("span", {
          class: "pv-conf-vazio" + (atrasada ? " late" : ""),
          title: venc ? `${n}ª parcela — ${atrasada ? "Venceu" : "Vence"} ${formatDateBR(venc)}${atrasada ? " (em atraso)" : ""}` : `${n}ª parcela`,
        })]));
        continue;
      }
      if (pago.pago_em.slice(0, 7) !== mesKey(state.producaoMes)) {
        // paga em outro mês: aparece como histórico, travada (é desfeita no mês em que foi paga)
        const box = el("input", { type: "checkbox", class: "com-check pv-check-adm", disabled: "disabled", title: `Paga em ${formatDateBR(pago.pago_em)} (outro mês)`, "aria-label": `Parcela ${n} de ${v.cliente}` });
        box.checked = true;
        tr.appendChild(el("td", { class: "com-p" }, [box]));
        continue;
      }
      if (somenteLeitura()) {
        // vendedor: só vê que foi paga (sem desfazer, sem marcação de comissão do pós-vendas)
        const box = el("input", { type: "checkbox", class: "com-check", disabled: "disabled", title: `Paga em ${formatDateBR(pago.pago_em)}`, "aria-label": `Parcela ${n} de ${v.cliente}` });
        box.checked = true;
        tr.appendChild(el("td", { class: "com-p" }, [box]));
        continue;
      }
      const comissionada = parcelaComissionada(v, n);
      const box = el("input", {
        type: "checkbox",
        class: "com-check" + (comissionada ? " pv-check-com" : ""),
        title: `Paga em ${formatDateBR(pago.pago_em)} · ${fmtMoney(valorPagamento(v, pago))}${comissionada ? " · entra na comissão do pós-vendas" : ""} — desmarque para desfazer a baixa`,
        "aria-label": `Parcela ${n} de ${v.cliente}`,
      });
      box.checked = true;
      box.addEventListener("change", async () => {
        box.disabled = true;
        await desfazerBaixa(v, n);
        renderConfirmacoes(); // volta a marcação se a ação foi cancelada ou falhou
      });
      tr.appendChild(el("td", { class: "com-p" }, [box]));
    }
    const pagasN = new Set([...pagos.keys(), ...(state.pagasAdm.get(v.id) || new Map()).keys()]).size;
    const total = s.cob?.prazo ?? null;
    tr.appendChild(el("td", { class: "com-p com-count" + (total && pagasN >= total ? " done" : "") }, total ? `${pagasN}/${total}` : String(pagasN)));
    tbody.appendChild(tr);
  });
}

// ---------- ADIMPLÊNCIA ----------
["adi-adm", "adi-vendedor"].forEach((id) => document.getElementById(id).addEventListener("change", () => {
  state.filters.adimplencia = { adm: document.getElementById("adi-adm").value, vendedor: document.getElementById("adi-vendedor").value };
  renderAdimplencia();
}));
// Valores somados são sempre em CRÉDITO da venda (produção), contado uma vez por cliente.
function credito(v) { return Number(v.valor_venda) || 0; }
function somaCredito(vendas) { return vendas.reduce((s, v) => s + credito(v), 0); }
function statsDe(vendas) {
  const inad = vendas.filter((v) => inadimplente(sit(v)));
  return {
    total: vendas.length,
    inad: inad.length,
    pct: pct(vendas.length - inad.length, vendas.length),
    creditoTotal: somaCredito(vendas),
    creditoAtraso: somaCredito(inad),
  };
}
function renderAdimplencia() {
  const { adm, vendedor } = state.filters.adimplencia;
  const base = state.vendas.filter((v) => acompanhado(sit(v))
    && (!adm || v.administradora === adm) && (!vendedor || v.vendedor === vendedor));
  const geral = statsDe(base);
  document.getElementById("adi-pct").textContent = fmtPct(geral.pct);
  document.getElementById("adi-total").textContent = geral.total;
  document.getElementById("adi-inad").textContent = geral.inad;
  document.getElementById("adi-valor").textContent = fmtMoney(geral.creditoAtraso);
  document.getElementById("adi-valor-hint").textContent = geral.creditoTotal
    ? `${fmtPct(pct(geral.creditoAtraso, geral.creditoTotal))} de ${fmtMoney(geral.creditoTotal)} em produção`
    : "";

  const aging = document.getElementById("adi-aging");
  aging.innerHTML = "";
  const inad = base.filter((v) => sit(v).status === "atraso");
  const faixas = AGING.map((b) => ({ label: b.label, n: inad.filter((v) => sit(v).maxAtraso >= b.min && sit(v).maxAtraso <= b.max).length }));
  faixas.push({ label: "Canceladas", n: base.filter((v) => sit(v).status === "cancelada").length });
  faixas.forEach(({ label, n }, i) => {
    const cancelada = i === AGING.length;
    const lista = cancelada ? base.filter((v) => sit(v).status === "cancelada")
      : inad.filter((v) => sit(v).maxAtraso >= AGING[i].min && sit(v).maxAtraso <= AGING[i].max);
    const conteudo = [el("div", { class: "pv-aging-n" }, n), el("div", { class: "pv-aging-label" }, label)];
    aging.appendChild(n
      ? el("button", { type: "button", class: "pv-aging-item has pv-clicavel", title: "Ver os clientes", onclick: () => abrirListaInad(cancelada ? "Cotas canceladas" : `Em atraso: ${label}`, lista) }, conteudo)
      : el("div", { class: "pv-aging-item" }, conteudo));
  });
  // card "Inadimplentes" (atraso + canceladas) também abre a lista
  const cardInad = document.getElementById("adi-inad").closest(".summary-card");
  cardInad.classList.toggle("pv-clicavel", geral.inad > 0);
  cardInad.title = geral.inad > 0 ? "Ver os clientes inadimplentes" : "";
  cardInad.onclick = geral.inad > 0 ? () => abrirListaInad("Clientes inadimplentes", base.filter((v) => inadimplente(sit(v)))) : null;

  const semCobranca = state.vendas.filter((v) => sit(v).status === "sem_cobranca" && (!adm || v.administradora === adm) && (!vendedor || v.vendedor === vendedor)).length;
  renderStatsTable("adi-por-adm", agrupar(base, (v) => v.administradora), "Administradora");
  renderStatsTable("adi-por-vendedor", agrupar(base, (v) => v.vendedor), "Vendedor");
  const porMes = agrupar(base, (v) => v.data_venda.slice(0, 7));
  porMes.sort((a, b) => b.key.localeCompare(a.key));
  porMes.forEach((g) => { const [y, m] = g.key.split("-"); g.label = `${MONTH_NAMES[Number(m) - 1]} ${y}`; });
  renderStatsTable("adi-por-mes", porMes, "Mês da venda", { preserveOrder: true });
  if (semCobranca) {
    document.getElementById("adi-por-mes").appendChild(el("div", { class: "pv-footnote" },
      semCobranca > 1 ? `${semCobranca} clientes com grupo sem dia de vencimento ficam fora do cálculo.` : "1 cliente com grupo sem dia de vencimento fica fora do cálculo."));
  }
}
// Janela flutuante com os clientes de um card (em atraso / canceladas). Clique no nome abre a ficha.
const listaOverlay = document.getElementById("lista-inad-overlay");
document.getElementById("lista-inad-close").addEventListener("click", fecharListaInad);
listaOverlay.addEventListener("click", (e) => { if (e.target === listaOverlay) fecharListaInad(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !listaOverlay.classList.contains("hidden") && fichaOverlay.classList.contains("hidden")) fecharListaInad(); });
function fecharListaInad() { listaOverlay.classList.add("hidden"); }
function abrirListaInad(titulo, vendas) {
  const ordenadas = [...vendas].sort((a, b) => (sit(b).maxAtraso || 0) - (sit(a).maxAtraso || 0) || a.cliente.localeCompare(b.cliente));
  document.getElementById("lista-inad-title").textContent = titulo;
  document.getElementById("lista-inad-sub").textContent =
    `${ordenadas.length} cliente${ordenadas.length === 1 ? "" : "s"} · ${fmtMoney(somaCredito(ordenadas))} em crédito`;
  const corpo = document.getElementById("lista-inad-body");
  corpo.innerHTML = "";
  const tbody = el("tbody");
  ordenadas.forEach((v) => {
    const st = sit(v);
    const atraso = st.status === "cancelada" ? "Cota cancelada"
      : `${st.atrasadas.length} parcela${st.atrasadas.length === 1 ? "" : "s"} · ${st.maxAtraso} dia${st.maxAtraso === 1 ? "" : "s"}`;
    tbody.appendChild(el("tr", {}, [
      el("td", {}, [
        el("div", { class: "pv-nome-linha" }, [
          el("span", { class: `pv-adimp ${st.status}`, "aria-hidden": "true" }),
          el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => { fecharListaInad(); openFicha(v.id); } }, v.cliente),
        ]),
        el("div", { class: "pv-muted pv-lista-inad-sub" }, [adminBadge(v.administradora), ` ${v.vendedor}`]),
      ]),
      el("td", { class: "pv-strong pv-nowrap" }, `${v.grupo || "—"}/${v.cota || "—"}`),
      el("td", { class: "pv-nowrap" }, atraso),
      el("td", { class: "pv-nowrap" }, fmtMoney(credito(v))),
    ]));
  });
  corpo.appendChild(el("div", { class: "table-scroll" }, [el("table", { class: "pv-table" }, [
    el("thead", {}, [el("tr", {}, [el("th", {}, "Cliente"), el("th", {}, "Grupo/cota"), el("th", {}, "Atraso"), el("th", {}, "Crédito")])]),
    tbody,
  ])]));
  listaOverlay.classList.remove("hidden");
}
function agrupar(vendas, keyFn) {
  const map = new Map();
  vendas.forEach((v) => { const k = keyFn(v) || "—"; if (!map.has(k)) map.set(k, []); map.get(k).push(v); });
  return [...map.entries()].map(([key, vs]) => ({ key, label: key, ...statsDe(vs) }));
}
function renderStatsTable(id, grupos, titulo, opts = {}) {
  const box = document.getElementById(id);
  box.innerHTML = "";
  if (!grupos.length) { box.appendChild(emptyState("Sem clientes com dados de cobrança.")); return; }
  if (!opts.preserveOrder) grupos.sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || b.total - a.total);
  const table = el("table", { class: "pv-table pv-stats" }, [
    el("thead", {}, [el("tr", {}, [el("th", {}, titulo), el("th", {}, "Clientes"), el("th", {}, "Inadimplentes"), el("th", {}, "Crédito em atraso"), el("th", { class: "pv-bar-col" }, "Adimplência")])]),
  ]);
  const tbody = el("tbody");
  grupos.forEach((g) => {
    const cls = g.pct === null ? "" : g.pct >= 90 ? "ok" : g.pct >= 75 ? "warn" : "crit";
    tbody.appendChild(el("tr", {}, [
      el("td", { class: "pv-strong" }, g.label),
      el("td", {}, g.total),
      el("td", {}, g.inad),
      el("td", {}, fmtMoney(g.creditoAtraso)),
      el("td", { class: "pv-bar-col" }, [el("div", { class: "pv-bar" }, [
        el("div", { class: "pv-bar-track" }, [el("div", { class: `pv-bar-fill ${cls}`, style: `width:${g.pct ?? 0}%` })]),
        el("span", { class: "pv-bar-val" }, fmtPct(g.pct)),
      ])]),
    ]));
  });
  table.appendChild(tbody);
  box.appendChild(el("div", { class: "table-scroll" }, [table]));
}

// ---------- LEMBRETES ----------
const lembreteForm = document.getElementById("lembrete-form");
lembreteForm.elements["data"].value = isoDate(today());
lembreteForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(lembreteForm);
  const horaAviso = lerHoraAviso(fd);
  if (!horaAviso) return;
  const ok = await criarLembrete({
    titulo: fd.get("titulo").trim(),
    data: fd.get("data"),
    ...horaAviso,
    repetir_dias: fd.get("repetir_dias") ? Number(fd.get("repetir_dias")) : null,
    venda_id: fd.get("venda_id") || null,
    descricao: fd.get("descricao").trim() || null,
  });
  if (ok) { lembreteForm.reset(); lembreteForm.elements["data"].value = isoDate(today()); }
});
// hora (opcional) + aviso sonoro; aviso exige hora. Devolve null se inválido.
function lerHoraAviso(fd) {
  const hora = fd.get("hora") || null;
  const avisar = fd.get("avisar_min");
  if (avisar !== "" && avisar !== null && !hora) { showToast("Para avisar com som, informe a hora do lembrete."); return null; }
  return { hora, avisar_min: avisar !== "" && avisar !== null ? Number(avisar) : null };
}
function horaCurta(h) { return h ? h.slice(0, 5) : ""; }
function ordenarLembretes() {
  state.lembretes.sort((a, b) => a.data.localeCompare(b.data) || (a.hora || "99").localeCompare(b.hora || "99"));
}
async function criarLembrete(payload) {
  const { data, error } = await sb.from("posvendas_lembretes").insert({ ...payload, created_by: userEmail() }).select().single();
  if (error) { showToast("Erro ao salvar lembrete: " + error.message); return false; }
  state.lembretes.push(data);
  ordenarLembretes();
  showToast("Lembrete salvo.");
  refreshViews();
  return true;
}
async function concluirLembrete(l) {
  const concluido_em = new Date().toISOString();
  const { error } = await sb.from("posvendas_lembretes").update({ concluido_em }).eq("id", l.id);
  if (error) { showToast("Erro ao salvar: " + error.message); return; }
  l.concluido_em = concluido_em;
  if (l.repetir_dias) {
    // o próximo conta a partir da data do lembrete (ou de hoje, se ele estava atrasado)
    const base = parseDate(l.data) < today() ? today() : parseDate(l.data);
    await criarLembrete({ titulo: l.titulo, descricao: l.descricao, venda_id: l.venda_id, repetir_dias: l.repetir_dias, data: isoDate(addDays(base, l.repetir_dias)), hora: l.hora ?? null, avisar_min: l.avisar_min ?? null });
    return;
  }
  showToast("Lembrete concluído.");
  refreshViews();
}
async function reabrirLembrete(l) {
  const { error } = await sb.from("posvendas_lembretes").update({ concluido_em: null }).eq("id", l.id);
  if (error) { showToast("Erro ao salvar: " + error.message); return; }
  l.concluido_em = null;
  refreshViews();
}
async function excluirLembrete(l) {
  if (!confirm(`Excluir o lembrete "${l.titulo}"?`)) return;
  const { error } = await sb.from("posvendas_lembretes").delete().eq("id", l.id);
  if (error) { showToast("Erro ao excluir: " + error.message); return; }
  state.lembretes = state.lembretes.filter((x) => x.id !== l.id);
  refreshViews();
}
function lembreteRow(l, opts = {}) {
  const v = l.venda_id ? vendaById(l.venda_id) : null;
  const atraso = !l.concluido_em ? diffDays(today(), parseDate(l.data)) : 0;
  const hora = l.hora ? ` · ${horaCurta(l.hora)}` : "";
  const quando = l.concluido_em ? `Concluído em ${formatDateTimeBR(l.concluido_em)}`
    : atraso > 0 ? `Atrasado ${atraso} dia${atraso > 1 ? "s" : ""} (${formatDateBR(l.data)}${hora})`
    : atraso === 0 ? `Hoje${hora}` : formatDateBR(l.data) + hora;
  const aviso = !l.concluido_em && l.hora && l.avisar_min != null
    ? el("span", { class: "pv-aviso-ic", title: l.avisar_min ? `Aviso com som ${l.avisar_min} min antes` : "Aviso com som na hora" }, l.avisar_min ? `🔔 ${l.avisar_min}min` : "🔔")
    : null;
  // ordem: data · nome do cliente · informação (na ficha do cliente o nome é omitido)
  return el("div", { class: "pend-client-row pv-row" + (l.concluido_em ? " pv-done" : "") }, [
    el("span", { class: "pv-lembrete-data" + (atraso > 0 ? " late" : "") }, [quando, aviso]),
    opts.semCliente ? null : el("span", { class: "pv-lembrete-cliente" }, [
      v ? el("button", { type: "button", class: "pv-link pend-client-name", onclick: () => openFicha(v.id) }, v.cliente) : el("span", { class: "pv-muted" }, "—"),
    ]),
    el("div", { class: "pv-lembrete-txt" }, [
      el("div", { class: "pv-strong" }, [l.titulo, l.repetir_dias ? el("span", { class: "pv-repeat", title: "Repete a cada " + l.repetir_dias + " dias" }, ` ↻ ${l.repetir_dias}d`) : null]),
      l.descricao ? el("div", { class: "pv-muted" }, l.descricao) : null,
    ]),
    l.concluido_em
      ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => reabrirLembrete(l) }, "Reabrir")
      : el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => concluirLembrete(l) }, "Concluir"),
    el("button", { type: "button", class: "icon-btn pv-icon-sm", title: "Excluir", onclick: () => excluirLembrete(l) }, "✕"),
  ]);
}
function renderLembretes() {
  const pend = state.lembretes.filter((l) => !l.concluido_em);
  const conc = state.lembretes.filter((l) => l.concluido_em).sort((a, b) => b.concluido_em.localeCompare(a.concluido_em)).slice(0, 20);
  document.getElementById("lembretes-pend-count").textContent = `${pend.length} pendente${pend.length === 1 ? "" : "s"}`;
  fillList("lembretes-pendentes", pend, "Nenhum lembrete pendente.", (l) => lembreteRow(l));
  fillList("lembretes-concluidos", conc, "Nenhum lembrete concluído nos últimos 30 dias.", (l) => lembreteRow(l));
}

// ---------- GRUPOS ----------
function renderGrupos() {
  const map = new Map();
  state.vendas.forEach((v) => {
    if (!v.grupo) return;
    const k = grupoKey(v.administradora, v.grupo);
    if (!map.has(k)) map.set(k, { administradora: v.administradora, grupo: v.grupo, n: 0 });
    map.get(k).n++;
  });
  const grupos = [...map.values()].sort((a, b) =>
    (state.grupos.has(grupoKey(a.administradora, a.grupo)) - state.grupos.has(grupoKey(b.administradora, b.grupo)))
    || a.administradora.localeCompare(b.administradora) || a.grupo.localeCompare(b.grupo, "pt-BR", { numeric: true }));
  const tbody = document.getElementById("grupos-tbody");
  tbody.innerHTML = "";
  if (!grupos.length) { tbody.appendChild(el("tr", {}, [el("td", { colspan: "4" }, [emptyState("Nenhum grupo cadastrado no administrativo.")])])); return; }
  grupos.forEach((g) => {
    const dia = state.grupos.get(grupoKey(g.administradora, g.grupo));
    const input = el("input", { type: "number", min: "1", max: "31", class: "pv-dia-input", value: dia ?? "", placeholder: "—" });
    input.addEventListener("change", () => salvarDiaGrupo(g.administradora, g.grupo, input));
    tbody.appendChild(el("tr", {}, [
      el("td", {}, [adminBadge(g.administradora)]),
      el("td", { class: "pv-strong" }, g.grupo),
      el("td", {}, g.n),
      el("td", {}, [input, dia ? null : el("span", { class: "pv-tag sem_cobranca pv-ml" }, "Preencher")]),
    ]));
  });
}
async function salvarDiaGrupo(administradora, grupo, input) {
  const raw = input.value.trim();
  const k = grupoKey(administradora, grupo);
  let error;
  if (!raw) {
    ({ error } = await sb.from("posvendas_grupos").delete().eq("administradora", administradora).eq("grupo", grupo));
    if (!error) state.grupos.delete(k);
  } else {
    const dia = Number(raw);
    if (!Number.isInteger(dia) || dia < 1 || dia > 31) { showToast("Informe um dia entre 1 e 31."); return; }
    ({ error } = await sb.from("posvendas_grupos").upsert({ administradora, grupo, dia_vencimento: dia, updated_at: new Date().toISOString() }));
    if (!error) state.grupos.set(k, dia);
  }
  if (error) { showToast("Erro ao salvar: " + error.message); return; }
  showToast(raw ? `Grupo ${grupo}: vence todo dia ${raw}.` : `Dia do grupo ${grupo} removido.`);
  refreshViews();
}

// ---------- baixa manual ----------
async function darBaixa(venda, numero, pagoEm) {
  if (!pagoEm) { showToast("Informe a data do pagamento."); return; }
  // valor da parcela: da cobrança salva ou da estimada pelo cadastro (demais_parcelas)
  const valor = sit(venda)?.cob?.valor_parcela ?? venda.demais_parcelas ?? null;
  const row = { venda_id: venda.id, numero, pago_em: pagoEm, valor, created_by: userEmail() };
  const { error } = await sb.from("posvendas_pagamentos").upsert(row);
  if (error) { showToast("Erro ao dar baixa: " + error.message); return; }
  if (!state.pagamentos.has(venda.id)) state.pagamentos.set(venda.id, new Map());
  state.pagamentos.get(venda.id).set(numero, row);
  showToast(`Baixa da ${numero}ª parcela de ${venda.cliente}.`);
  refreshViews();
}
async function desfazerBaixa(venda, numero) {
  if (!confirm(`Desfazer a baixa da ${numero}ª parcela de ${venda.cliente}?`)) return;
  const { error } = await sb.from("posvendas_pagamentos").delete().eq("venda_id", venda.id).eq("numero", numero);
  if (error) { showToast("Erro ao desfazer: " + error.message); return; }
  state.pagamentos.get(venda.id)?.delete(numero);
  refreshViews();
}
async function resolverPromessa(p) {
  const resolvido_em = new Date().toISOString();
  const { error } = await sb.from("posvendas_anotacoes").update({ resolvido_em }).eq("id", p.id);
  if (error) { showToast("Erro ao salvar: " + error.message); return; }
  p.resolvido_em = resolvido_em;
  state.promessas = state.promessas.filter((x) => x.id !== p.id);
  if (fichaState.anotacoes) fichaState.anotacoes.forEach((a) => { if (a.id === p.id) a.resolvido_em = resolvido_em; });
  refreshViews();
}

// ---------- FICHA DO CLIENTE ----------
const fichaOverlay = document.getElementById("ficha-overlay");
const fichaState = { anotacoes: null, mostrarTodas: false };
document.getElementById("ficha-close").addEventListener("click", closeFicha);
fichaOverlay.addEventListener("click", (e) => { if (e.target.id === "ficha-overlay") closeFicha(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !fichaOverlay.classList.contains("hidden")) closeFicha(); });

async function openFicha(id) {
  state.fichaId = id;
  fichaState.anotacoes = null;
  fichaState.mostrarTodas = false;
  fichaOverlay.classList.remove("hidden");
  renderFicha();
  const { data, error } = await sb.from("posvendas_anotacoes").select("*").eq("venda_id", id).order("created_at", { ascending: false });
  if (state.fichaId !== id) return;
  if (error) { showToast("Erro ao carregar histórico: " + error.message); return; }
  fichaState.anotacoes = data || [];
  renderFicha();
}
function closeFicha() {
  state.fichaId = null;
  fichaOverlay.classList.add("hidden");
}

function detail(k, v) { return el("div", { class: "detail-item" }, [el("span", { class: "k" }, k), el("span", { class: "v" }, v ?? "—")]); }
function sectionTitle(txt, extra) { return el("div", { class: "pv-section-title" }, [el("span", {}, txt), extra || null]); }
function whatsappLink(numero) {
  const digits = (numero || "").replace(/\D/g, "");
  if (digits.length < 10) return numero || "—";
  const full = digits.length <= 11 ? "55" + digits : digits;
  return el("a", { href: `https://wa.me/${full}`, target: "_blank", rel: "noopener", class: "pv-link" }, numero);
}

function renderFicha() {
  const v = vendaById(state.fichaId);
  if (!v) { closeFicha(); return; }
  const s = sit(v);
  document.getElementById("ficha-title").textContent = v.cliente;
  const sub = document.getElementById("ficha-sub");
  sub.innerHTML = "";
  sub.append(adminBadge(v.administradora), ` Grupo ${v.grupo || "—"} · Cota ${v.cota || "—"} · `, situacaoTag(s));

  const body = document.getElementById("ficha-body");
  const scroll = body.scrollTop;
  body.innerHTML = "";
  body.appendChild(el("div", { class: "detail-grid" }, [
    detail("Vendedor", v.vendedor),
    detail("Contrato", v.numero_contrato),
    detail("Telefone", whatsappLink(v.numero_contato)),
    detail("E-mail", v.email),
    detail("Data da venda", formatDateBR(v.data_venda)),
    detail("Assembleia", formatDateBR(v.data_assembleia)),
    detail("Crédito", v.valor_venda ? fmtMoney(Number(v.valor_venda)) : "—"),
    detail("Plano / tabela", [v.tipo_plano, v.tabela].filter(Boolean).join(" · ") || "—"),
    detail("Tipo", [v.parcelinha ? "Parcelinha" : "Adesão", v.parcela_antecipada ? `antecipou${v.meses_antecipados ? " " + v.meses_antecipados + " meses" : ""}` : null].filter(Boolean).join(" · ")),
  ]));

  body.appendChild(somenteLeitura() ? buildCobrancaResumo(v, s) : buildCobrancaForm(v, s));
  if (s.cob) body.appendChild(buildParcelas(v, s));
  body.appendChild(buildHistorico(v));
  if (!somenteLeitura()) body.appendChild(buildLembretesCliente(v));
  body.scrollTop = scroll;
}

// Modo vendedor: dados de cobrança só para consulta
function buildCobrancaResumo(v, s) {
  const wrap = el("div", { class: "pv-section" });
  wrap.appendChild(sectionTitle("Cobrança"));
  const dia = state.grupos.get(grupoKey(v.administradora, v.grupo));
  const cota = SITUACOES_COTA.find((o) => o.value === (s.cota || "ativa"))?.label || "Ativa";
  wrap.appendChild(el("div", { class: "detail-grid" }, [
    detail("Situação", adimplenciaTitulo(s)),
    detail("Situação da cota", cota),
    detail("Valor da parcela", s.cob?.valor_parcela != null ? fmtMoney(Number(s.cob.valor_parcela)) : "—"),
    detail("Dia de vencimento", dia ? `Todo dia ${dia}` : "Ainda não definido"),
    detail("Próxima parcela", s.proxima ? `${s.proxima.numero}ª · ${formatDateBR(s.proxima.venc)}` : "—"),
  ]));
  return wrap;
}

function sugestaoCobranca(v) {
  // Acompanhamos a partir da parcela seguinte à última já paga no administrativo (adesão, antecipadas
  // ou mapa de comissão). A 1ª parcela (paga no fechamento) vale para a PRIMEIRA ASSEMBLEIA do cliente,
  // então a 2ª vence no mês seguinte à assembleia; sem data de assembleia, no mês seguinte à venda.
  // Cada parcela já paga cobre um mês. Ex.: venda 20/09, assembleia 20/10 → 2ª vence em novembro.
  const primeira = Math.max(2, ultimaPagaAdm(v) + 1);
  const venda = parseDate(v.data_venda);
  const base = v.data_assembleia ? parseDate(v.data_assembleia) : venda;
  const mes = new Date(base.getFullYear(), base.getMonth() + 1 + (primeira - 2), 1);
  const diaGrupo = state.grupos.get(grupoKey(v.administradora, v.grupo));
  const dia = Math.min(diaGrupo || venda.getDate(), lastDayOfMonth(mes.getFullYear(), mes.getMonth()));
  return {
    valor_parcela: v.demais_parcelas ?? "",
    primeira_parcela_numero: primeira,
    primeiro_vencimento: isoDate(new Date(mes.getFullYear(), mes.getMonth(), dia)),
    prazo: "",
    ativo: true,
    observacao: "",
  };
}

function buildCobrancaForm(v, s) {
  const cob = s.cob || sugestaoCobranca(v);
  const salva = s.cob && !s.cob.estimada;
  const diaGrupo = state.grupos.get(grupoKey(v.administradora, v.grupo));
  const wrap = el("div", { class: "pv-section" });
  wrap.appendChild(sectionTitle("Dados de cobrança", salva ? null
    : el("span", { class: "pv-tag sem_cobranca" }, s.cob ? "Estimado pelo cadastro — salve só se precisar ajustar" : "Grupo sem dia de vencimento")));
  const form = el("div", { class: "client-form-grid pv-cob-form" }, [
    el("label", {}, ["Valor da parcela", el("input", { type: "number", step: "0.01", min: "0", name: "valor_parcela", value: cob.valor_parcela ?? "" })]),
    el("label", {}, ["Dia de vencimento do grupo", el("input", { type: "number", min: "1", max: "31", name: "dia_grupo", value: diaGrupo ?? "", placeholder: "Usa o dia da data abaixo" })]),
    el("label", {}, ["1ª parcela acompanhada (nº)", el("input", { type: "number", min: "1", name: "primeira_parcela_numero", value: cob.primeira_parcela_numero, required: "required" })]),
    el("label", {}, ["Vencimento dessa parcela", el("input", { type: "date", name: "primeiro_vencimento", value: cob.primeiro_vencimento, required: "required" })]),
    el("label", {}, ["Prazo (total de parcelas)", el("input", { type: "number", min: "1", name: "prazo", value: cob.prazo ?? "", placeholder: "Opcional" })]),
    el("label", {}, ["Situação da cota", el("select", { name: "situacao", title: "Quitada sai da adimplência · Cancelada conta como inadimplente · Contemplada conta normalmente" },
      SITUACOES_COTA.map((o) => el("option", { value: o.value, selected: situacaoCota(s.cob) === o.value ? "selected" : null }, o.label)))]),
    el("label", { class: "span-2" }, ["Observação", el("input", { name: "observacao", value: cob.observacao ?? "" })]),
  ]);
  const btn = el("button", { type: "submit", class: "btn btn-primary btn-sm" }, salva ? "Salvar alterações" : "Salvar dados de cobrança");
  const formEl = el("form", {}, [form, el("div", { class: "client-form-actions" }, [btn])]);
  formEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try { await salvarCobranca(v, new FormData(formEl)); } finally { btn.disabled = false; }
  });
  wrap.appendChild(formEl);
  return wrap;
}
async function salvarCobranca(v, fd) {
  const diaRaw = (fd.get("dia_grupo") || "").trim();
  const diaAtual = state.grupos.get(grupoKey(v.administradora, v.grupo));
  if (v.grupo && diaRaw && Number(diaRaw) !== diaAtual) {
    const dia = Number(diaRaw);
    if (!Number.isInteger(dia) || dia < 1 || dia > 31) { showToast("Dia de vencimento deve ser entre 1 e 31."); return; }
    const { error } = await sb.from("posvendas_grupos").upsert({ administradora: v.administradora, grupo: v.grupo, dia_vencimento: dia, updated_at: new Date().toISOString() });
    if (error) { showToast("Erro ao salvar o dia do grupo: " + error.message); return; }
    state.grupos.set(grupoKey(v.administradora, v.grupo), dia);
  }
  const row = {
    venda_id: v.id,
    valor_parcela: fd.get("valor_parcela") ? Number(fd.get("valor_parcela")) : null,
    primeira_parcela_numero: Number(fd.get("primeira_parcela_numero")),
    primeiro_vencimento: fd.get("primeiro_vencimento"),
    prazo: fd.get("prazo") ? Number(fd.get("prazo")) : null,
    situacao: fd.get("situacao"),
    ativo: ["ativa", "contemplada"].includes(fd.get("situacao")), // coluna antiga, mantida em sincronia
    observacao: (fd.get("observacao") || "").trim() || null,
    updated_at: new Date().toISOString(),
  };
  if (!state.cobranca.has(v.id)) row.created_by = userEmail();
  const { data, error } = await sb.from("posvendas_cobranca").upsert(row).select().single();
  if (error) { showToast("Erro ao salvar: " + error.message); return; }
  state.cobranca.set(v.id, data);
  showToast("Dados de cobrança salvos.");
  refreshViews();
}

function buildParcelas(v, s) {
  const wrap = el("div", { class: "pv-section" });
  const hoje = today();
  // por padrão: todas as vencidas + as próximas 3; o resto fica atrás do "ver todas"
  let lista = s.parcelas;
  const futuras = lista.filter((p) => p.venc > hoje && !p.pagamento);
  const escondidas = fichaState.mostrarTodas ? 0 : Math.max(0, futuras.length - 3);
  if (escondidas) { const corte = new Set(futuras.slice(3).map((p) => p.numero)); lista = lista.filter((p) => !corte.has(p.numero)); }
  const pagas = s.parcelas.filter((p) => p.pagamento).length;
  wrap.appendChild(sectionTitle(`Parcelas · ${pagas} com baixa`, escondidas || fichaState.mostrarTodas
    ? el("button", { type: "button", class: "pv-link", onclick: () => { fichaState.mostrarTodas = !fichaState.mostrarTodas; renderFicha(); } }, fichaState.mostrarTodas ? "Mostrar menos" : `Ver mais ${escondidas} futuras`)
    : null));
  if (!lista.length) { wrap.appendChild(emptyState("Nenhuma parcela no período.")); return wrap; }
  const tbody = el("tbody");
  lista.forEach((p) => { // ordem crescente: 2ª, 3ª, 4ª...
    const statusTxt = p.pagamento ? `Pago em ${formatDateBR(p.pagamento.pago_em)}` : p.status === "atraso" ? `${p.atraso} dia${p.atraso > 1 ? "s" : ""} de atraso` : p.status === "hoje" ? "Vence hoje" : "A vencer";
    const statusCls = p.pagamento ? "em_dia" : p.status === "atraso" ? "atraso" : p.status === "hoje" ? "sem_cobranca" : "aberto";
    let acao;
    if (somenteLeitura()) {
      acao = null; // vendedor só consulta: sem baixa nem desfazer
    } else if (p.pagamento) {
      acao = el("button", { type: "button", class: "pv-link pv-muted", onclick: () => desfazerBaixa(v, p.numero) }, "desfazer");
    } else {
      const data = el("input", { type: "date", class: "pv-date-sm", value: isoDate(hoje) });
      acao = el("div", { class: "pv-baixa" }, [data, el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => darBaixa(v, p.numero, data.value) }, "Dar baixa")]);
    }
    tbody.appendChild(el("tr", { class: p.status === "atraso" ? "pv-row-late" : "" }, [
      el("td", { class: "pv-strong" }, `${p.numero}ª`),
      el("td", {}, formatDateBR(p.venc)),
      el("td", {}, [el("span", { class: `pv-tag ${statusCls}` }, statusTxt)]),
      el("td", { class: "pv-right" }, [acao]),
    ]));
  });
  wrap.appendChild(el("div", { class: "table-scroll" }, [el("table", { class: "pv-table pv-parcelas" }, [
    el("thead", {}, [el("tr", {}, [el("th", {}, "Nº"), el("th", {}, "Vencimento"), el("th", {}, "Situação"), el("th", {}, "")])]),
    tbody,
  ])]));
  return wrap;
}

function buildHistorico(v) {
  const wrap = el("div", { class: "pv-section" });
  wrap.appendChild(sectionTitle("Histórico de contatos e promessas"));
  // vendedor só registra "Contato feito" (o banco também só aceita esse tipo dele)
  const tipo = el("select", { name: "tipo" }, [
    el("option", { value: "contato" }, "Contato feito"),
    somenteLeitura() ? null : el("option", { value: "promessa" }, "Promessa de pagamento"),
    somenteLeitura() ? null : el("option", { value: "observacao" }, "Observação"),
  ]);
  const promessaLabel = el("label", { class: "hidden" }, ["Vai pagar em", el("input", { type: "date", name: "promessa_data", value: isoDate(addDays(today(), 3)) })]);
  tipo.addEventListener("change", () => promessaLabel.classList.toggle("hidden", tipo.value !== "promessa"));
  const texto = el("input", { name: "texto", required: "required", placeholder: somenteLeitura()
    ? "Conte como foi o contato com o cliente — o pós-vendas vai ver"
    : "Ex.: liguei, disse que paga na sexta" });
  const form = el("form", { class: "client-form-grid pv-hist-form" }, [
    el("label", {}, ["Tipo", tipo]),
    promessaLabel,
    el("label", { class: "span-2" }, ["Anotação", texto]),
    el("div", { class: "pv-hist-actions" }, [el("button", { type: "submit", class: "btn btn-primary btn-sm" }, "Registrar")]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const row = {
      venda_id: v.id,
      tipo: fd.get("tipo"),
      texto: fd.get("texto").trim(),
      promessa_data: fd.get("tipo") === "promessa" ? fd.get("promessa_data") || null : null,
      created_by: userEmail(),
    };
    const { data, error } = await sb.from("posvendas_anotacoes").insert(row).select().single();
    if (error) { showToast("Erro ao registrar: " + error.message); return; }
    fichaState.anotacoes = [data, ...(fichaState.anotacoes || [])];
    if (data.tipo === "promessa") state.promessas.push(data);
    showToast("Registrado.");
    refreshViews();
  });
  wrap.appendChild(form);

  if (fichaState.anotacoes === null) { wrap.appendChild(emptyState("Carregando histórico...")); return wrap; }
  if (!fichaState.anotacoes.length) { wrap.appendChild(emptyState("Nenhum registro ainda.")); return wrap; }
  const TIPO_LABEL = { contato: "Contato", promessa: "Promessa", observacao: "Observação" };
  const list = el("div", { class: "pv-timeline" });
  fichaState.anotacoes.forEach((a) => {
    const textoEl = el("div", { class: "pv-anot-texto" }, a.texto);
    const editarBtn = podeEditarAnotacao(a)
      ? el("button", { type: "button", class: "pv-link pv-anot-editar", onclick: () => editarAnotacao(a, textoEl, editarBtn) }, "editar")
      : null;
    list.appendChild(el("div", { class: "pv-timeline-item" }, [
      el("div", { class: "pv-timeline-head" }, [
        el("span", { class: `pv-tipo ${a.tipo}` }, TIPO_LABEL[a.tipo]),
        el("span", { class: "pv-muted" }, [formatDateTimeBR(a.created_at), a.created_by ? " · " : null, autorAnotacao(a.created_by), editarBtn ? " · " : null, editarBtn]),
      ]),
      textoEl,
      a.editado_em ? el("div", { class: "pv-muted pv-anot-editado" }, ["editado em ", formatDateTimeBR(a.editado_em), a.editado_por ? " por " : null, a.editado_por ? autorAnotacao(a.editado_por) : null]) : null,
      a.tipo === "promessa" ? el("div", { class: "pv-muted" }, [
        `Vai pagar em ${formatDateBR(a.promessa_data)} · `,
        a.resolvido_em ? "resolvida" : somenteLeitura() ? "em aberto" : el("button", { type: "button", class: "pv-link", onclick: () => resolverPromessa(a) }, "marcar como resolvida"),
      ]) : null,
    ]));
  });
  wrap.appendChild(list);
  return wrap;
}

// pós-vendas edita qualquer anotação; o vendedor só as que ele mesmo escreveu (o banco garante o mesmo — sql/017)
function podeEditarAnotacao(a) {
  if (!somenteLeitura()) return true;
  return !!a.created_by && a.created_by.toLowerCase() === (userEmail() || "").toLowerCase();
}
function editarAnotacao(a, textoEl, botao) {
  if (textoEl.dataset.editando) return;
  textoEl.dataset.editando = "1";
  const original = a.texto;
  const campo = el("textarea", { class: "pv-anot-campo", rows: "3" });
  campo.value = original;
  const fechar = (novo) => { delete textoEl.dataset.editando; textoEl.innerHTML = ""; textoEl.textContent = novo; if (botao) botao.disabled = false; };
  const salvar = el("button", { type: "button", class: "btn btn-primary btn-sm" }, "Salvar");
  const cancelar = el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => fechar(original) }, "Cancelar");
  salvar.addEventListener("click", async () => {
    const novo = campo.value.trim();
    if (!novo) { showToast("A anotação não pode ficar vazia."); return; }
    if (novo === original) { fechar(original); return; }
    salvar.disabled = true;
    const { data, error } = await sb.from("posvendas_anotacoes").update({ texto: novo }).eq("id", a.id).select().single();
    if (error || !data) { salvar.disabled = false; showToast("Erro ao salvar: " + (error ? error.message : "sem permissão")); return; }
    Object.assign(a, data);
    showToast("Anotação atualizada.");
    refreshViews();
  });
  textoEl.innerHTML = "";
  textoEl.appendChild(campo);
  textoEl.appendChild(el("div", { class: "pv-anot-acoes" }, [salvar, cancelar]));
  if (botao) botao.disabled = true;
  campo.focus();
}

function buildLembretesCliente(v) {
  const wrap = el("div", { class: "pv-section" });
  wrap.appendChild(sectionTitle("Lembretes deste cliente"));
  const titulo = el("input", { name: "titulo", required: "required", placeholder: "Ex.: confirmar pagamento da 3ª parcela" });
  const data = el("input", { type: "date", name: "data", required: "required", value: isoDate(addDays(today(), 1)) });
  const form = el("form", { class: "client-form-grid pv-hist-form" }, [
    el("label", { class: "span-2" }, ["O que fazer", titulo]),
    el("label", {}, ["Data", data]),
    el("label", {}, ["Hora (opcional)", el("input", { type: "time", name: "hora" })]),
    el("label", {}, ["Avisar com som", el("select", { name: "avisar_min" }, [
      el("option", { value: "" }, "Sem aviso"),
      el("option", { value: "0" }, "Na hora"),
      el("option", { value: "5" }, "5 minutos antes"),
      el("option", { value: "10" }, "10 minutos antes"),
    ])]),
    el("div", { class: "pv-hist-actions" }, [el("button", { type: "submit", class: "btn btn-primary btn-sm" }, "Criar lembrete")]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const horaAviso = lerHoraAviso(new FormData(form));
    if (!horaAviso) return;
    await criarLembrete({ titulo: titulo.value.trim(), data: data.value, venda_id: v.id, ...horaAviso });
  });
  wrap.appendChild(form);
  const doCliente = state.lembretes.filter((l) => l.venda_id === v.id && !l.concluido_em);
  if (doCliente.length) doCliente.forEach((l) => wrap.appendChild(lembreteRow(l, { semCliente: true })));
  return wrap;
}

// ---------- AVISO SONORO DOS LEMBRETES ----------
// Funciona com o sistema aberto numa aba do navegador (não precisa estar na frente).
// Para cada lembrete pendente com hora e aviso: toca um som, mostra um alerta na tela e, se
// permitido, uma notificação do Windows — 10 min antes, 5 min antes ou na hora.
const AVISOS_KEY = "posvendas-avisos-tocados";
const AVISO_TOLERANCIA_MIN = 30; // se o sistema abrir até 30 min depois do horário, ainda avisa
let audioCtx = null;

function avisosTocados() {
  try { return new Set(JSON.parse(localStorage.getItem(AVISOS_KEY) || "[]")); } catch (e) { return new Set(); }
}
function marcarTocado(chave) {
  const s = avisosTocados();
  s.add(chave);
  // guarda só os últimos 200 para não crescer sem fim
  try { localStorage.setItem(AVISOS_KEY, JSON.stringify([...s].slice(-200))); } catch (e) { /* sem armazenamento: só vale nesta visita */ }
  avisosDaSessao.add(chave);
}
const avisosDaSessao = new Set(); // reserva caso o navegador bloqueie o localStorage

function horarioDoLembrete(l) {
  const d = parseDate(l.data);
  const [h, m] = l.hora.split(":").map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
}

function destravarAudio() {
  // navegadores só liberam som depois de um clique na página
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch (e) { /* sem suporte a áudio */ }
}
document.addEventListener("click", destravarAudio);
document.addEventListener("keydown", destravarAudio);

function tocarSom() {
  destravarAudio();
  if (!audioCtx) return;
  // "plim-plim-plim" curto e agradável (3 notas)
  const t0 = audioCtx.currentTime + 0.02;
  [[880, 0], [1175, 0.18], [1568, 0.36]].forEach(([freq, atraso]) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + atraso);
    gain.gain.exponentialRampToValueAtTime(0.35, t0 + atraso + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + atraso + 0.5);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + atraso);
    osc.stop(t0 + atraso + 0.55);
  });
}

function mostrarAlerta(l, texto) {
  let box = document.getElementById("pv-alertas");
  if (!box) { box = el("div", { id: "pv-alertas", class: "pv-alertas", role: "alert" }); document.body.appendChild(box); }
  const v = l.venda_id ? vendaById(l.venda_id) : null;
  const card = el("div", { class: "pv-alerta" }, [
    el("div", { class: "pv-alerta-head" }, [el("span", {}, "🔔 Lembrete"), el("span", { class: "pv-muted" }, texto)]),
    el("div", { class: "pv-strong" }, l.titulo),
    v ? el("button", { type: "button", class: "pv-link", onclick: () => { openFicha(v.id); card.remove(); } }, v.cliente) : null,
    l.descricao ? el("div", { class: "pv-muted" }, l.descricao) : null,
    el("div", { class: "pv-alerta-acoes" }, [
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: async () => { card.remove(); await concluirLembrete(l); } }, "Concluir"),
      el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => card.remove() }, "Fechar"),
    ]),
  ]);
  box.appendChild(card);
}

function dispararAviso(l, minutosParaHora) {
  const texto = minutosParaHora > 0 ? `em ${minutosParaHora} min (${horaCurta(l.hora)})` : `agora (${horaCurta(l.hora)})`;
  if (EMBUTIDO) {
    // dentro do sistema unificado o pós-vendas pode estar escondido atrás de outra aba:
    // quem toca o som e mostra o alerta é a tela principal
    const v = l.venda_id ? vendaById(l.venda_id) : null;
    avisarSistema({ tipo: "aviso-lembrete", id: l.id, titulo: l.titulo, descricao: l.descricao || "", cliente: v ? v.cliente : "", vendaId: v ? v.id : null, texto });
    return;
  }
  tocarSom();
  mostrarAlerta(l, texto);
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      const v = l.venda_id ? vendaById(l.venda_id) : null;
      new Notification(`Lembrete ${texto}`, { body: l.titulo + (v ? ` — ${v.cliente}` : ""), icon: "logo.png", tag: "lembrete-" + l.id });
    }
  } catch (e) { /* notificação do sistema é opcional */ }
}

function checarAvisos() {
  if (!state.session || !state.hasAccess) return;
  const agora = new Date();
  const tocados = avisosTocados();
  state.lembretes.forEach((l) => {
    if (l.concluido_em || !l.hora || l.avisar_min == null) return;
    const chave = `${l.id}|${l.data}|${l.hora}|${l.avisar_min}`;
    if (tocados.has(chave) || avisosDaSessao.has(chave)) return;
    const horario = horarioDoLembrete(l);
    const momentoAviso = new Date(horario.getTime() - l.avisar_min * 60000);
    if (agora < momentoAviso) return;
    if (agora - horario > AVISO_TOLERANCIA_MIN * 60000) return; // passou muito do horário: não toca mais
    marcarTocado(chave);
    dispararAviso(l, Math.max(0, Math.ceil((horario - agora) / 60000)));
  });
}
setInterval(checarAvisos, 15000);

function atualizarStatusAviso() {
  const elStatus = document.getElementById("aviso-status");
  if (!elStatus) return;
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  elStatus.textContent = perm === "granted"
    ? "Avisos ativos: som + notificação do Windows (com o sistema aberto numa aba)."
    : perm === "denied"
      ? "Avisos com som ativos. Notificação do Windows bloqueada no navegador."
      : "Avisos sonoros: deixe o sistema aberto numa aba. Clique em Testar som para liberar.";
}
document.getElementById("aviso-testar").addEventListener("click", async () => {
  if (EMBUTIDO) { avisarSistema({ tipo: "testar-som" }); return; } // a tela principal toca e pede a permissão
  tocarSom();
  try { if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission(); } catch (e) { /* opcional */ }
  atualizarStatusAviso();
});
atualizarStatusAviso();

// ---------- DENTRO DO SISTEMA UNIFICADO ----------
// Quando aberto dentro do "Sistema Infinity" (menu com Administrativo e Pós-vendas), o pós-vendas
// esconde o próprio menu e obedece ao menu da tela principal. Sozinho, funciona como sempre.
function avisarSistema(msg) {
  if (EMBUTIDO) window.parent.postMessage({ app: "posvendas", ...msg }, location.origin);
}
if (EMBUTIDO) {
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    const m = e.data || {};
    if (m.tipo === "abrir-aba") {
      const btn = document.querySelector(`.tab-btn[data-tab="${m.aba}"]`);
      if (btn && state.activeTab !== m.aba) btn.click();
    }
    if (m.tipo === "tema") setTheme(m.tema, false);
    if (m.tipo === "abrir-ficha" && m.vendaId) openFicha(m.vendaId);
    if (m.tipo === "resumo") {
      dadosProntos
        .then(() => avisarSistema({ tipo: "resumo-resposta", id: m.id, dados: resumoPosVendas() }))
        .catch((err) => avisarSistema({ tipo: "resumo-resposta", id: m.id, erro: String(err && err.message || err) }));
    }
    if (m.tipo === "concluir-lembrete") {
      const l = state.lembretes.find((x) => x.id === m.id);
      if (l && !l.concluido_em) concluirLembrete(l);
    }
  });
  // avisa o menu quando a aba muda por dentro (para destacar o item certo)
  document.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => avisarSistema({ tipo: "aba-mudou", aba: b.dataset.tab })));
}

// ---------- RESUMO PARA O PAINEL GERAL ----------
// Números do pós-vendas para o painel da diretoria no sistema unificado, com as mesmas regras
// das abas Adimplência e Confirmações (mês atual de pagamento).
let marcarDadosProntos;
const dadosProntos = new Promise((ok) => { marcarDadosProntos = ok; });
function resumoPosVendas() {
  const hoje = today();
  const mesAtual = mesKey(hoje);
  const acompanhados = state.vendas.filter((v) => acompanhado(sit(v)));
  const inad = acompanhados.filter((v) => inadimplente(sit(v)));
  // confirmações do mês: baixas com data deste mês
  const pagaramNoMes = state.vendas.filter((v) =>
    [...(state.pagamentos.get(v.id) || new Map()).values()].some((p) => p.pago_em.slice(0, 7) === mesAtual));
  let parcelasNoMes = 0;
  state.pagamentos.forEach((m) => m.forEach((p) => { if (p.pago_em.slice(0, 7) === mesAtual) parcelasNoMes++; }));
  // parcelas que vencem nos próximos 7 dias e ainda não têm baixa
  let vencem7 = 0;
  acompanhados.forEach((v) => (sit(v).parcelas || []).forEach((p) => {
    const d = diffDays(p.venc, hoje);
    if (!p.pagamento && d >= 0 && d <= 7) vencem7++;
  }));
  return {
    acompanhados: acompanhados.length,
    inadimplentes: inad.length,
    pctAdimplencia: pct(acompanhados.length - inad.length, acompanhados.length),
    creditoTotal: somaCredito(acompanhados),
    creditoAtraso: somaCredito(inad),
    emAtraso: acompanhados.filter((v) => sit(v).status === "atraso").length,
    canceladas: acompanhados.filter((v) => sit(v).status === "cancelada").length,
    contempladas: state.vendas.filter((v) => sit(v).cota === "contemplada").length,
    semVencimento: state.vendas.filter((v) => sit(v).status === "sem_cobranca").length,
    confirmados: { clientes: pagaramNoMes.length, parcelas: parcelasNoMes, credito: somaCredito(pagaramNoMes) },
    vencem7,
    lembretesHoje: state.lembretes.filter((l) => !l.concluido_em && parseDate(l.data) <= hoje).length,
  };
}
