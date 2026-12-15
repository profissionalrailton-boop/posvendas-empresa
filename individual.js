// Negócios › Reunião individual (só gestão): todos os números de um vendedor no mês de produção ou na quinzena,
// lado a lado com a média da equipe, para conduzir a reunião individual. Números vêm da RPC reuniao_individual (sql/079).
let riMes = null;          // primeiro dia do mês (AAAA-MM-01)
let riQuinzena = "mes";    // "mes" | "1" | "2"
let riVendedor = null;
let riDados = null;

const riFmtMoeda = (n) => (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const riFmtNum = (n, casas = 0) => (Number(n) || 0).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const riPct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
const RI_ETAPAS = { oportunidade: "Oportunidade", contato: "Contato", agendamento: "Agendamento", reuniao: "Reunião", negociacao: "Negociação",
  documentacao: "Documentação", fechado: "Fechado", perdido: "Perdido", reciclagem: "Reciclagem", "—": "Sem etapa" };

function riMesAtual() {
  const d = new Date(Date.now() - 3 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
function riSomarMes(iso, k) {
  const [y, m] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return d.toISOString().slice(0, 10);
}
function riPeriodo() {
  const [y, m] = riMes.split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dd = (d) => `${riMes.slice(0, 8)}${String(d).padStart(2, "0")}`;
  if (riQuinzena === "1") return [dd(1), dd(15)];
  if (riQuinzena === "2") return [dd(16), dd(ultimo)];
  return [dd(1), dd(ultimo)];
}
const riNomeMes = (iso) => {
  const [y, m] = iso.split("-").map(Number);
  const s = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

async function carregarIndividual() {
  const raiz = document.getElementById("sx-individual");
  if (!riMes) riMes = riMesAtual();
  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "px-carregando" }, "Juntando os números…"));
  const [ini, fim] = riPeriodo();
  const { data, error } = await sb.rpc("reuniao_individual", { p_ini: ini, p_fim: fim });
  if (error) {
    raiz.innerHTML = "";
    raiz.appendChild(el("div", { class: "empty-state" }, "Não foi possível carregar os números: " + error.message));
    return;
  }
  riDados = data;
  desenharIndividual(raiz);
}

// vendedor "com atividade" no período: entra na média da equipe e na lista
function riTemAtividade(v) {
  return v.leads.recebidos + v.vendas.contratos + v.docs.total + v.atendimentos.total + v.reunioes.marcadas + v.reunioes.no_periodo + v.perdas.total > 0;
}

function desenharIndividual(raiz) {
  const todos = riDados.vendedores || [];
  const lista = todos.filter((x) => x.ativo || riTemAtividade(x));
  const ativos = lista.filter(riTemAtividade);
  if (!riVendedor || !lista.some((v) => v.vendedor === riVendedor)) riVendedor = (ativos[0] || lista[0] || {}).vendedor || null;
  const v = lista.find((x) => x.vendedor === riVendedor);
  const media = (f) => (ativos.length ? ativos.reduce((s, x) => s + (Number(f(x)) || 0), 0) / ativos.length : 0);
  const [ini, fim] = riPeriodo();

  raiz.innerHTML = "";
  // ---------- topo e filtros ----------
  const selVend = el("select", { class: "ri-select", "aria-label": "Vendedor" },
    lista.map((x) => el("option", { value: x.vendedor }, x.vendedor + (x.ativo ? "" : " (desligado)") + (riTemAtividade(x) ? "" : " · sem números"))));
  selVend.value = riVendedor || "";
  selVend.addEventListener("change", () => { riVendedor = selVend.value; desenharIndividual(raiz); });
  const qBtn = (val, txt) => el("button", { type: "button", class: "ri-seg" + (riQuinzena === val ? " ativo" : ""),
    onclick: () => { riQuinzena = val; carregarIndividual(); } }, txt);
  const ehMesAtual = riMes >= riMesAtual();
  raiz.appendChild(el("div", { class: "px-topo" }, [
    el("div", {}, [
      el("h1", {}, "Reunião individual"),
      el("p", { class: "px-sub" }, "Os números do vendedor no período, comparados com a média de quem teve movimento na equipe. Datas em horário de Fortaleza."),
    ]),
    el("div", { class: "ri-filtros" }, [
      selVend,
      el("div", { class: "rs-semana" }, [
        el("button", { type: "button", class: "btn btn-secondary btn-sm", title: "Mês anterior", onclick: () => { riMes = riSomarMes(riMes, -1); carregarIndividual(); } }, "‹"),
        el("span", {}, riNomeMes(riMes)),
        el("button", { type: "button", class: "btn btn-secondary btn-sm", title: "Próximo mês", disabled: ehMesAtual ? "" : null,
          onclick: () => { if (!ehMesAtual) { riMes = riSomarMes(riMes, 1); carregarIndividual(); } } }, "›"),
      ]),
      el("div", { class: "ri-segs" }, [qBtn("mes", "Mês inteiro"), qBtn("1", "1ª quinzena"), qBtn("2", "2ª quinzena")]),
    ]),
  ]));
  if (!v) { raiz.appendChild(el("div", { class: "px-vazio" }, "Nenhum vendedor com números nesse período.")); return; }

  const curta = (iso) => iso.split("-").reverse().slice(0, 2).join("/");
  raiz.appendChild(el("div", { class: "ri-cab" }, [
    riDados.fotos && riDados.fotos[v.vendedor] ? el("img", { class: "ri-foto", src: riDados.fotos[v.vendedor], alt: "" }) : el("div", { class: "ri-foto ri-foto-vazia" }, v.vendedor.charAt(0)),
    el("div", {}, [
      el("div", { class: "ri-nome" }, v.vendedor),
      el("div", { class: "px-sub" }, `${v.equipe ? "Equipe " + v.equipe + " · " : ""}${curta(ini)} a ${curta(fim)}${v.ativo ? "" : " · desligado"}`),
    ]),
  ]));

  // ---------- assuntos para a reunião (IA) ----------
  raiz.appendChild(riIaCaixa(v.vendedor));

  // ---------- helpers de cartão ----------
  // compara com a média: ▲ acima, ▼ abaixo (menorMelhor inverte a cor, ex.: tempo de 1º contato)
  const comp = (valor, med, fmt = (n) => riFmtNum(n, 1), menorMelhor = false) => {
    if (!ativos.length || ativos.length < 2) return null;
    const dif = valor - med;
    const bom = menorMelhor ? dif < 0 : dif > 0;
    const igual = Math.abs(dif) < 1e-9 || (med !== 0 && Math.abs(dif / med) < 0.05);
    return el("div", { class: "ri-comp " + (igual ? "" : bom ? "ri-bom" : "ri-ruim") }, `${igual ? "≈" : dif > 0 ? "▲" : "▼"} equipe: ${fmt(med)}`);
  };
  const kpi = (titulo, valor, sub, compEl, cls = "") => el("div", { class: "px-card " + cls }, [
    el("div", { class: "px-titulo" }, titulo), el("div", { class: "px-valor" }, valor), sub ? el("div", { class: "px-sub" }, sub) : null, compEl]);
  const secao = (titulo, sub, corpo) => el("section", { class: "px-secao" }, [
    el("div", { class: "px-secao-cab" }, [el("h2", {}, titulo), sub ? el("p", { class: "px-secao-sub" }, sub) : null]), corpo]);
  const barras = (titulo, obj, rotulos = {}) => {
    const itens = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...itens.map((i) => i[1]));
    return el("div", { class: "px-card px-lista" }, [el("div", { class: "px-titulo" }, titulo),
      itens.length ? el("div", { class: "px-barras" }, itens.map(([k, n]) => el("div", { class: "px-barra-linha" }, [
        el("span", { class: "px-barra-nome", title: rotulos[k] || k }, rotulos[k] || k),
        el("div", { class: "px-barra-trilho" }, [el("div", { class: "px-barra", style: `width:${(n / max) * 100}%` })]),
        el("span", { class: "px-barra-valor" }, String(n))]))) : el("div", { class: "px-vazio" }, "Nada no período.")]);
  };
  const linhas = (titulo, pares) => el("div", { class: "px-card" }, [el("div", { class: "px-titulo" }, titulo),
    el("div", { class: "ri-linhas" }, pares.filter(Boolean).map(([k, val, dica]) => el("div", { class: "ri-linha", title: dica || "" }, [el("span", {}, k), el("b", {}, val)])))]);

  // ---------- resumo ----------
  const tm = v.vendas.contratos ? v.vendas.total / v.vendas.contratos : 0;
  raiz.appendChild(secao("Resumo do período", null, el("div", { class: "px-grid px-kpis" }, [
    kpi("Vendido", riFmtMoeda(v.vendas.total), `${v.vendas.contratos} contrato${v.vendas.contratos === 1 ? "" : "s"}${tm ? " · ticket " + riFmtMoeda(tm) : ""}`,
      comp(v.vendas.total, media((x) => x.vendas.total), riFmtMoeda), "px-destaque"),
    kpi("Documentações", riFmtNum(v.docs.total), `${v.docs.aprovadas} aprovada${v.docs.aprovadas === 1 ? "" : "s"} · ${v.docs.desistiu} desistiu`, comp(v.docs.total, media((x) => x.docs.total))),
    kpi("Reuniões realizadas", riFmtNum(v.reunioes.realizadas), `${v.reunioes.no_periodo} com data no período · ${v.reunioes.marcadas} marcada${v.reunioes.marcadas === 1 ? "" : "s"} nele`,
      comp(v.reunioes.realizadas, media((x) => x.reunioes.realizadas))),
    kpi("Leads recebidos", riFmtNum(v.leads.recebidos), `${v.leads.sem_contato} ainda sem contato`, comp(v.leads.recebidos, media((x) => x.leads.recebidos))),
    kpi("Atendimentos gravados", riFmtNum(v.atendimentos.total), v.atendimentos.nota_media != null ? `nota média ${riFmtNum(v.atendimentos.nota_media, 1)} (${v.atendimentos.avaliados} avaliados)` : "sem nota no período",
      comp(v.atendimentos.total, media((x) => x.atendimentos.total))),
  ])));

  // ---------- meta (do mês de produção) ----------
  if (v.meta && (Number(v.meta.parcelinha) || Number(v.meta.adesao))) {
    const barraMeta = (rot, feito, meta) => {
      const p = riPct(feito, meta);
      return el("div", { class: "px-card" }, [el("div", { class: "px-titulo" }, `Meta ${rot}`),
        el("div", { class: "px-valor" }, p === null ? "—" : p + "%"),
        el("div", { class: "px-sub" }, `${riFmtMoeda(feito)} de ${riFmtMoeda(meta)}`),
        el("div", { class: "px-barra-trilho ri-meta-trilho" }, [el("div", { class: "px-barra", style: `width:${Math.min(100, p || 0)}%` })])]);
    };
    raiz.appendChild(secao("Meta", riQuinzena === "mes" ? "Meta do mês contra o vendido no mês." : "A meta é do mês inteiro; aqui aparece só o vendido nesta quinzena.",
      el("div", { class: "px-grid px-kpis" }, [
        Number(v.meta.parcelinha) ? barraMeta("Parcelinha", v.vendas.parcelinha_total, Number(v.meta.parcelinha)) : null,
        Number(v.meta.adesao) ? barraMeta("Adesão", v.vendas.normal_total, Number(v.meta.adesao)) : null,
      ])));
  }

  // ---------- funil ----------
  const etapasFunil = [
    ["Leads recebidos", v.leads.recebidos, media((x) => x.leads.recebidos)],
    ["Primeiro contato feito", v.leads.contatados, media((x) => x.leads.contatados)],
    ["Documentações", v.docs.total, media((x) => x.docs.total)],
    ["Vendas", v.vendas.contratos, media((x) => x.vendas.contratos)],
  ];
  const maxF = Math.max(1, ...etapasFunil.map((e) => e[1]));
  raiz.appendChild(secao("Funil do período", "Cada etapa contada no período (não é o mesmo grupo de leads do começo ao fim). A % é sobre a etapa de cima.",
    el("div", { class: "px-card ri-funil" }, etapasFunil.map(([rot, n, med], i) => {
      const ant = i ? etapasFunil[i - 1][1] : null;
      const conv = i ? riPct(n, ant) : null;
      return el("div", { class: "ri-funil-linha" }, [
        el("span", { class: "ri-funil-rot" }, rot),
        el("div", { class: "px-barra-trilho ri-funil-trilho" }, [el("div", { class: "px-barra", style: `width:${(n / maxF) * 100}%` })]),
        el("b", {}, riFmtNum(n)),
        el("span", { class: "ri-funil-conv" }, conv === null ? "" : `${conv}%`),
        el("span", { class: "ri-funil-med" }, `equipe ${riFmtNum(med, 1)}`),
      ]);
    }))));

  // ---------- leads e pipeline ----------
  const parados = v.carteira.parados;
  raiz.appendChild(secao("Leads e pipeline", "Recebidos = distribuídos para o vendedor no período. A carteira é a foto de hoje.",
    el("div", { class: "px-grid px-duplo" }, [
      linhas("Leads do período", [
        ["Recebidos", riFmtNum(v.leads.recebidos)],
        ["Com primeiro contato feito", `${riFmtNum(v.leads.contatados)}${riPct(v.leads.contatados, v.leads.recebidos) !== null ? " (" + riPct(v.leads.contatados, v.leads.recebidos) + "%)" : ""}`],
        ["Ainda em Oportunidade (sem contato)", riFmtNum(v.leads.sem_contato)],
        ["Tempo médio até o 1º contato", v.leads.horas_1o_contato != null ? riFmtHoras(v.leads.horas_1o_contato) : "—", "Da distribuição até o lead sair de Oportunidade"],
        ["Desses, já perdidos", riFmtNum(v.leads.perdidos)],
        ["Movidos para Agendamento", riFmtNum(v.avancos.agendamento)],
        ["Movidos para Reunião", riFmtNum(v.avancos.reuniao)],
        ["Movidos para Negociação", riFmtNum(v.avancos.negociacao)],
        ["Movidos para Documentação", riFmtNum(v.avancos.documentacao)],
        v.avancos.reciclagem ? ["Reaproveitados da Reciclagem", riFmtNum(v.avancos.reciclagem)] : null,
      ]),
      barras("Recebidos por origem", riJuntarOrigens(v.leads.origens)),
      barras(`Carteira hoje · ${riFmtNum(v.carteira.total)} ativos`, v.carteira.etapas, RI_ETAPAS),
      el("div", { class: "px-card " + (parados > 0 && v.carteira.total && parados / v.carteira.total > 0.4 ? "px-atencao" : "") }, [
        el("div", { class: "px-titulo" }, "Parados há 3 dias ou mais"),
        el("div", { class: "px-valor" }, riFmtNum(parados)),
        el("div", { class: "px-sub" }, v.carteira.total ? `${riPct(parados, v.carteira.total)}% da carteira ativa sem nenhuma movimentação recente` : "Sem carteira ativa"),
      ]),
    ])));

  // ---------- perdas ----------
  raiz.appendChild(secao(`Perdas · ${riFmtNum(v.perdas.total)} no período`, "Leads marcados como perdidos no período, por motivo e pela etapa em que estavam.",
    el("div", { class: "px-grid px-duplo" }, [barras("Por motivo", v.perdas.motivos), barras("Etapa em que foi perdido", v.perdas.etapas, RI_ETAPAS)])));

  // ---------- reuniões, documentações, atendimentos ----------
  const compar = riPct(v.reunioes.realizadas, v.reunioes.realizadas + v.reunioes.canceladas);
  const docVenda = riPct(v.vendas.contratos, v.docs.total);
  raiz.appendChild(secao("Reuniões, documentações e atendimentos", null, el("div", { class: "px-grid px-duplo" }, [
    linhas("Reuniões", [
      ["Marcadas no período", riFmtNum(v.reunioes.marcadas)],
      ["Com data no período", riFmtNum(v.reunioes.no_periodo)],
      ["Realizadas", riFmtNum(v.reunioes.realizadas)],
      ["Canceladas", riFmtNum(v.reunioes.canceladas)],
      ["Remarcadas", riFmtNum(v.reunioes.remarcadas)],
      ["Ainda sem resultado", riFmtNum(v.reunioes.pendentes)],
      ["Comparecimento", compar === null ? "—" : compar + "%", "Realizadas ÷ (realizadas + canceladas)"],
      ["Online / presencial", `${v.reunioes.online} / ${v.reunioes.presencial}`],
    ]),
    linhas("Documentações", [
      ["Documentações", riFmtNum(v.docs.total)],
      ["Aprovadas", riFmtNum(v.docs.aprovadas)],
      ["Levantando entrada", riFmtNum(v.docs.levantando_entrada)],
      ["Desistiram", riFmtNum(v.docs.desistiu)],
      ["Vendas ÷ documentações", docVenda === null ? "—" : docVenda + "%", "Contratos do período divididos pelas documentações do período"],
    ]),
    linhas("Atendimentos gravados", [
      ["Gravações enviadas", riFmtNum(v.atendimentos.total)],
      ["Atendimentos / fechamentos", `${v.atendimentos.atendimentos} / ${v.atendimentos.fechamentos}`],
      ["Atendimento que gerou documentação", riFmtNum(v.atendimentos.gerou_doc)],
      ["Atendimento sem documentação", riFmtNum(v.atendimentos.sem_doc)],
      ["Fechamento: vendeu / não fechou", `${v.atendimentos.vendeu} / ${v.atendimentos.nao_fechou}`],
      ["Nota média", v.atendimentos.nota_media != null ? riFmtNum(v.atendimentos.nota_media, 1) : "—"],
      ["Duração média", v.atendimentos.duracao_min != null ? riFmtNum(v.atendimentos.duracao_min, 1) + " min" : "—"],
      ["Análises de fechamento", riFmtNum(v.analises)],
    ]),
  ])));

  // ---------- vendas ----------
  raiz.appendChild(secao("Vendas", null, el("div", { class: "px-grid px-duplo" }, [
    linhas("Produção", [
      ["Contratos", riFmtNum(v.vendas.contratos)],
      ["Crédito vendido", riFmtMoeda(v.vendas.total)],
      ["Ticket médio", tm ? riFmtMoeda(tm) : "—"],
      ["Parcelinha", `${v.vendas.parcelinha_qtd} · ${riFmtMoeda(v.vendas.parcelinha_total)}`],
      ["Normal (adesão)", `${v.vendas.normal_qtd} · ${riFmtMoeda(v.vendas.normal_total)}`],
      ["Comissão do vendedor", riFmtMoeda(v.vendas.comissao)],
    ]),
    linhas("Perfil das vendas", [
      ["Embracon / Âncora", `${v.vendas.embracon} / ${v.vendas.ancora}`],
      ["Veículo / Imóvel", `${v.vendas.veiculo} / ${v.vendas.imovel}`],
      ["Com parcela antecipada", riFmtNum(v.vendas.antecipadas)],
    ]),
  ])));

  // ---------- comparativo com a equipe ----------
  const cols = [
    ["Vendido", (x) => x.vendas.total, riFmtMoeda],
    ["Contratos", (x) => x.vendas.contratos],
    ["Docs", (x) => x.docs.total],
    ["Reuniões realizadas", (x) => x.reunioes.realizadas],
    ["Leads", (x) => x.leads.recebidos],
    ["1º contato (h)", (x) => x.leads.horas_1o_contato, (n) => (n == null ? "—" : riFmtNum(n, 1))],
    ["Perdas", (x) => x.perdas.total],
    ["Gravações", (x) => x.atendimentos.total],
    ["Nota", (x) => x.atendimentos.nota_media, (n) => (n == null ? "—" : riFmtNum(n, 1))],
  ];
  const ordenados = [...ativos].sort((a, b) => b.vendas.total - a.vendas.total || b.docs.total - a.docs.total);
  raiz.appendChild(secao("Comparativo com a equipe", "Quem teve movimento no período, ordenado pelo vendido. Clique num nome para abrir os números dele.",
    el("div", { class: "px-card ri-tabela-box" }, [el("table", { class: "ri-tabela" }, [
      el("thead", {}, [el("tr", {}, [el("th", {}, "Vendedor"), ...cols.map((c) => el("th", {}, c[0]))])]),
      el("tbody", {}, ordenados.map((x) => el("tr", { class: x.vendedor === v.vendedor ? "ri-eu" : "", onclick: () => { riVendedor = x.vendedor; desenharIndividual(raiz); window.scrollTo({ top: 0, behavior: "smooth" }); } },
        [el("td", {}, x.vendedor), ...cols.map(([, f, fmt]) => el("td", {}, (fmt || riFmtNum)(f(x))))]))),
    ])])));
}

function riFmtHoras(h) {
  if (h < 1) return Math.round(h * 60) + " min";
  if (h < 48) return riFmtNum(h, 1) + " h";
  return riFmtNum(h / 24, 1) + " dias";
}

// origens digitadas de jeitos diferentes ("INDICAÇÃO" / "indicação") viram uma só
function riJuntarOrigens(obj) {
  const out = {};
  Object.entries(obj || {}).forEach(([k, n]) => {
    const sem = (t) => t.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const chave = sem(k);
    const nome = Object.keys(out).find((x) => sem(x) === chave) || (k === k.toUpperCase() ? k.charAt(0) + k.slice(1).toLowerCase() : k);
    out[nome] = (out[nome] || 0) + n;
  });
  return out;
}

// ---------- Assuntos para a reunião (IA) — sql/080 + n8n "Sistema Infinity - Reunião individual (IA)" ----------
const RI_IA_WEBHOOK = "https://n8n.infinitypromvendas.com.br/webhook/reuniao-individual-ia";
let riIaTimer = null;
const RI_IA_TIPOS = { elogiar: ["Elogiar", "ri-ia-bom"], melhorar: ["Melhorar", "ri-ia-melhorar"], atencao: ["Atenção", "ri-ia-atencao"] };

function riIaCaixa(vendedor) {
  const box = el("div", { class: "px-card ri-ia" }, el("div", { class: "px-carregando" }, "Procurando análise salva…"));
  riIaCarregar(box, vendedor);
  return box;
}
async function riIaCarregar(box, vendedor) {
  clearTimeout(riIaTimer);
  const [ini, fim] = riPeriodo();
  const { data, error } = await sb.from("reuniao_ia").select("id, status, resumo, pontos, erro, criado_em, pronta_em")
    .eq("vendedor", vendedor).eq("ini", ini).eq("fim", fim).order("criado_em", { ascending: false }).limit(1);
  if (!box.isConnected) return; // trocou de vendedor ou período: essa caixa saiu da tela
  riIaDesenhar(box, vendedor, error ? { status: "erro", erro: error.message } : (data && data[0]) || null);
}
async function riIaGerar(box, vendedor) {
  const [ini, fim] = riPeriodo();
  riIaDesenhar(box, vendedor, { status: "pendente" });
  const { data: id, error } = await sb.rpc("reuniao_ia_pedir", { p_vendedor: vendedor, p_ini: ini, p_fim: fim });
  if (error) { riIaDesenhar(box, vendedor, { status: "erro", erro: error.message }); return; }
  try {
    await fetch(RI_IA_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
  } catch (e) { /* o pedido fica salvo; a próxima checagem mostra o resultado */ }
  riIaCarregar(box, vendedor);
}
function riIaTexto(a) {
  const p = a.pontos || {};
  const linhas = ["Resumo: " + (a.resumo || ""), ""];
  (p.itens || []).forEach((x, i) => {
    linhas.push(`${i + 1}. [${(RI_IA_TIPOS[x.tipo] || ["Ponto"])[0]}] ${x.titulo}`);
    if (x.dados) linhas.push("   Números: " + x.dados);
    if (x.como_abordar) linhas.push("   Como abordar: " + x.como_abordar);
  });
  if ((p.combinados || []).length) { linhas.push("", "Combinados:"); p.combinados.forEach((c) => linhas.push("- " + c)); }
  return linhas.join("\n");
}
function riIaDesenhar(box, vendedor, a) {
  if (riVendedor !== vendedor) return;
  box.innerHTML = "";
  const gerando = a && (a.status === "pendente" || a.status === "processando");
  const btGerar = el("button", { type: "button", class: "btn btn-primary btn-sm", disabled: gerando ? "" : null, onclick: () => riIaGerar(box, vendedor) },
    gerando ? "Gerando…" : a && a.status === "pronta" ? "↻ Gerar de novo" : "✨ Gerar assuntos com IA");
  const acoes = [btGerar];
  if (a && a.status === "pronta") {
    acoes.unshift(el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: async () => {
      try { await navigator.clipboard.writeText(riIaTexto(a)); showToast("Assuntos copiados."); } catch (e) { showToast("Não foi possível copiar."); }
    } }, "Copiar"));
  }
  box.appendChild(el("div", { class: "ri-ia-topo" }, [
    el("div", {}, [el("div", { class: "px-titulo" }, "✨ Assuntos para a reunião"),
      el("div", { class: "px-sub" }, "A IA lê os números deste período, compara com a equipe e sugere o que conversar com o vendedor.")]),
    el("div", { class: "ri-ia-acoes" }, acoes),
  ]));
  if (!a) { box.appendChild(el("div", { class: "px-vazio" }, "Ainda não foi gerado para este vendedor e período.")); return; }
  if (gerando) {
    box.appendChild(el("div", { class: "px-carregando" }, "Analisando os números… leva cerca de 30 segundos."));
    riIaTimer = setTimeout(() => riIaCarregar(box, vendedor), 4000);
    return;
  }
  if (a.status === "erro") { box.appendChild(el("div", { class: "ri-ia-erro" }, "Não deu certo: " + (a.erro || "erro desconhecido") + " Tente gerar de novo.")); return; }
  const p = a.pontos || {};
  box.appendChild(el("p", { class: "ri-ia-resumo" }, a.resumo || ""));
  box.appendChild(el("div", { class: "ri-ia-pontos" }, (p.itens || []).map((x) => {
    const [rot, cls] = RI_IA_TIPOS[x.tipo] || RI_IA_TIPOS.atencao;
    return el("div", { class: "ri-ia-ponto " + cls }, [
      el("div", { class: "ri-ia-ponto-cab" }, [el("span", { class: "ri-ia-tag" }, rot), el("b", {}, x.titulo)]),
      x.dados ? el("div", { class: "ri-ia-dados" }, "📊 " + x.dados) : null,
      x.como_abordar ? el("div", { class: "ri-ia-abordar" }, "💬 " + x.como_abordar) : null,
    ]);
  })));
  if ((p.combinados || []).length) {
    box.appendChild(el("div", { class: "ri-ia-combinados" }, [el("div", { class: "px-titulo" }, "Combinados sugeridos até a próxima reunião"),
      el("ul", {}, p.combinados.map((c) => el("li", {}, c)))]));
  }
  const quando = new Date(a.pronta_em || a.criado_em);
  box.appendChild(el("div", { class: "px-sub ri-ia-rodape" }, `Gerado em ${quando.toLocaleDateString("pt-BR")} às ${quando.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} com os números daquele momento. Sugestão da IA: confira antes de usar.`));
}
