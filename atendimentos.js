// Aba "Meus atendimentos": o vendedor GRAVA na hora ou ENVIA O ARQUIVO de um atendimento/fechamento.
// Depois de gravar (ou ao escolher o arquivo) ele informa cliente, tipo (Atendimento | Fechamento) e resultado
// (pegou documentação | não passou — vendeu | não fechou). A análise comercial é feita pelo n8n (fluxo "Sistema Infinity - Meus atendimentos").
// Banco: sql/025 (tabela atendimentos_gravacoes + funções atd_* + bucket privado "atendimentos").
//
// Robustez da gravação:
// - o áudio sobe em pedaços (ATD_PARTE_SEG) enquanto grava; cada pedaço fica guardado no aparelho (IndexedDB)
//   até confirmar o envio — se a internet cair ou a página fechar, ele sobe quando a aba for aberta de novo;
// - a tela é mantida acesa (Wake Lock); se o celular cortar o microfone (tela bloqueada / troca de app), a
//   gravação fica "interrompida" e o vendedor pode continuar (novo segmento na mesma gravação) ou finalizar;
// - "chamada no computador": grava a tela/aba compartilhada COM áudio + microfone, em estéreo
//   (vendedor à esquerda, cliente à direita). Obs.: a transcrição (Whisper) mistura os canais; quem fala é deduzido pela IA.
const ATD_PARTE_SEG = 60;                    // um pedaço por minuto de gravação
const ATD_PEDACO_ARQ = 2 * 1024 * 1024;      // arquivo enviado: pedaços de 2 MB (internet lenta envia aos poucos e o % anda)
const ATD_ENVIO_MAX_MS = 180000;             // um pedaço que não sobe em 3 min é tentado de novo
const ATD_MAX_ARQ = 600 * 1024 * 1024;       // limite de arquivo enviado
const ATD_SEG_MAX = 15 * 60;                 // gravação: novo arquivo a cada 15 min (limite de 25 MB da transcrição)
const ATD_ARQ_DIRETO = 24 * 1024 * 1024;     // arquivo até 24 MB em formato aceito vai como está; acima, é convertido
const ATD_ARQ_ACEITOS = new Set(["mp3", "m4a", "mp4", "wav", "webm", "ogg", "oga", "opus", "mpeg", "mpga", "flac"]);
const ATD_WAV_SEG = 300;                     // conversão: partes de 5 min em WAV 16 kHz mono (~9,6 MB)
const ATD_SOM_MIN = 0.004;                   // pico abaixo disso (~ -48 dB) conta como silêncio
const ATD_SEM_SOM_SEG = 20;                  // segundos seguidos sem som para avisar o vendedor
const ATD_SINAL_MIN = 0.0005;                // abaixo disso (~ -66 dB) o microfone não está mandando nada (mudo/desligado)
const ATD_SEM_SINAL_SEG = 4;                 // microfone sem sinal nenhum: avisa em poucos segundos
const ATD_TIPOS = { atendimento: "Atendimento", fechamento: "Fechamento" };
const ATD_RESULTADOS = {
  atendimento: [["documentacao", "Pegou documentação"], ["sem_documentacao", "Não passou documentação"]],
  fechamento: [["vendeu", "Vendeu"], ["nao_fechou", "Não fechou"]],
};
const ATD_RES_TXT = { documentacao: "Pegou documentação", sem_documentacao: "Não passou documentação", vendeu: "Vendeu", nao_fechou: "Não fechou" };
const ATD_RES_OK = new Set(["documentacao", "vendeu"]);
const ATD_STATUS = { gravando: "Incompleta", aguardando: "Aguardando análise", processando: "Analisando…", pronta: "Análise pronta", erro: "Erro na análise" };

let atdDados = null;   // { eu, uid, lista, filtro }
let atdRec = null;     // gravação em andamento nesta aba
let atdCanal = null;
let atdRecarregar = null;
const atdFila = [];    // pedaços aguardando envio: { chave, id, caminho, blob, tipo, prog, guardado }
let atdEnviando = false;
const atdEsperas = []; // { id, resolve } — quem espera a fila de uma gravação esvaziar
const atdFinalizandoAqui = new Set(); // formulário aberto esperando o envio: ele mesmo finaliza
const atdEnvio = {};   // id → { total, feitos }: progresso do envio em segundo plano
const atdEnvioSoma = (id) => { (atdEnvio[id] = atdEnvio[id] || { total: 0, feitos: 0 }).total++; };
const atdEnvioPct = (id) => { const e = atdEnvio[id]; return e && e.total ? Math.min(99, Math.round((e.feitos / e.total) * 100)) : 0; };
const atdEnvioTxt = (id) => ((atdEnvio[id] && atdEnvio[id].erro) ? "Falha no envio, tentando de novo… " : "Enviando áudio… ") + atdEnvioPct(id) + "%";
function atdPintarEnvio(id) {
  document.querySelectorAll('[data-atd-envio="' + id + '"]').forEach((sp) => {
    sp.textContent = atdEnvioTxt(id);
    sp.title = (atdEnvio[id] && atdEnvio[id].erro) || "";
  });
}

const atdDuracao = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(ss).padStart(2, "0");
};
const atdDataHora = (iso) => {
  const d = new Date(iso);
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
};
const atdMb = (b) => (b / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " MB";
const atdCelular = () => !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

// ---------- cópia local dos pedaços (IndexedDB) ----------
let atdBancoLocal = null;
function atdIdb() {
  if (atdBancoLocal) return atdBancoLocal;
  atdBancoLocal = new Promise((resolve) => {
    try {
      const req = indexedDB.open("infinity-atendimentos", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("pedacos", { keyPath: "chave" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return atdBancoLocal;
}
async function atdIdbFaz(modo, fn) {
  const db = await atdIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction("pedacos", modo);
      const req = fn(tx.objectStore("pedacos"));
      tx.oncomplete = () => resolve(req ? req.result : true);
      tx.onerror = tx.onabort = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
const atdIdbGuardar = (item) => atdIdbFaz("readwrite", (st) => st.put({ chave: item.chave, id: item.id, caminho: item.caminho, blob: item.blob, tipo: item.tipo, prog: item.prog }));
const atdIdbApagar = (chave) => atdIdbFaz("readwrite", (st) => st.delete(chave));
const atdIdbTodos = () => atdIdbFaz("readonly", (st) => st.getAll());

// formulário preenchido antes do áudio terminar de subir: finaliza sozinho quando a fila esvaziar
function atdFormGuardado(id, dados) {
  try {
    const k = "atd-form-" + id;
    if (dados === undefined) return JSON.parse(localStorage.getItem(k) || "null");
    if (dados === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(dados));
  } catch (e) { return null; }
  return null;
}

// id do login para montar a pasta do áudio: o já conhecido ou o da sessão guardada no navegador (não depende da rede)
async function atdUid() {
  if (atdDados && atdDados.uid) return atdDados.uid;
  try {
    const { data } = await sb.auth.getSession();
    const id = data && data.session && data.session.user ? data.session.user.id : null;
    if (id && atdDados) atdDados.uid = id;
    return id;
  } catch (e) { return null; }
}

// ---------- fila de envio ----------
async function atdEnfileirar(item, guardar) {
  item.guardado = !!guardar;
  atdFila.push(item);
  atdEnvioSoma(item.id);
  if (guardar) await atdIdbGuardar(item);
  atdEnviarFila();
}
const atdNaFila = (id) => atdFila.filter((x) => x.id === id).length;

async function atdEnviarFila() {
  if (atdEnviando) return;
  atdEnviando = true;
  try {
    while (atdFila.length) {
      const item = atdFila[0];
      if (item.caminho.startsWith("null/") || item.caminho.startsWith("undefined/")) {
        const uid = await atdUid();
        if (uid) {
          item.caminho = uid + item.caminho.slice(item.caminho.indexOf("/"));
          if (item.guardado) await atdIdbGuardar(item); // mesma chave: regrava com o caminho certo
        }
      }
      // envio travado (internet oscilando) não segura a fila para sempre: passa do tempo, tenta de novo
      const { error } = await Promise.race([
        sb.storage.from("atendimentos").upload(item.caminho, item.blob, { contentType: item.tipo || "application/octet-stream", upsert: true })
          .catch((e) => ({ error: e })),
        new Promise((r) => setTimeout(() => r({ error: { message: "o envio demorou demais (internet lenta ou instável)" } }), ATD_ENVIO_MAX_MS)),
      ]);
      if (error) {
        const msg = String(error.message || error);
        // recusado pela regra do banco: só desiste se a gravação foi descartada ou já foi para análise
        if (/row-level security|policy/i.test(msg)) {
          const { data: g, error: eG } = await sb.from("atendimentos_gravacoes").select("status").eq("id", item.id).maybeSingle();
          if (!eG && (!g || !["gravando", "aguardando"].includes(g.status))) {
            atdFila.shift();
            if (item.guardado) await atdIdbApagar(item.chave);
            if (!atdNaFila(item.id)) { delete atdEnvio[item.id]; atdFilaVazia(item.id); }
            continue;
          }
        }
        atdAvisoEnvio(true);
        if (atdEnvio[item.id]) { atdEnvio[item.id].erro = msg; atdPintarEnvio(item.id); }
        // falhou 3 vezes seguidas e há áudio de outra gravação esperando: vai para o fim da fila
        item.falhas = (item.falhas || 0) + 1;
        if (item.falhas >= 3 && atdFila.some((x) => x.id !== item.id)) {
          item.falhas = 0;
          const doMesmo = atdFila.filter((x) => x.id === item.id);
          const outros = atdFila.filter((x) => x.id !== item.id);
          atdFila.length = 0;
          atdFila.push(...outros, ...doMesmo);
        }
        await new Promise((r) => setTimeout(r, navigator.onLine ? 5000 : 15000));
        continue;
      }
      atdAvisoEnvio(false);
      if (atdEnvio[item.id]) atdEnvio[item.id].erro = null;
      item.falhas = 0;
      const p = item.prog;
      await sb.rpc("atd_progresso", { p_id: item.id, p_segmentos: p.seg, p_partes: p.partes, p_tamanho: p.bytes, p_duracao: p.dur == null ? null : Math.round(p.dur) });
      atdFila.shift();
      if (item.guardado) await atdIdbApagar(item.chave);
      if (atdEnvio[item.id]) atdEnvio[item.id].feitos++;
      if (!atdNaFila(item.id)) { delete atdEnvio[item.id]; atdFilaVazia(item.id); }
      else atdPintarEnvio(item.id);
      atdPintarRec();
    }
  } finally {
    atdEnviando = false;
  }
}
window.addEventListener("online", () => atdEnviarFila());

async function atdFilaVazia(id) {
  for (let i = atdEsperas.length - 1; i >= 0; i--) if (atdEsperas[i].id === id) { atdEsperas[i].resolve(); atdEsperas.splice(i, 1); }
  const form = atdFormGuardado(id);
  if (form && !(atdRec && atdRec.id === id) && !atdFinalizandoAqui.has(id)) {
    const { error } = await sb.rpc("atd_finalizar", { p_id: id, p_cliente: form.cliente, p_tipo: form.tipo, p_resultado: form.resultado });
    if (!error) { atdFormGuardado(id, null); showToast("Gravação de " + form.cliente + " enviada ✅"); }
    atdMudou();
  }
}
const atdEsperarFila = (id) => (atdNaFila(id) ? new Promise((resolve) => atdEsperas.push({ id, resolve })) : Promise.resolve());

// pedaços que ficaram no aparelho (página fechada, internet caiu): sobem de novo
async function atdRetomarGuardados() {
  const todos = await atdIdbTodos();
  if (!todos || !todos.length) return;
  todos.sort((a, b) => (a.chave < b.chave ? -1 : 1)).forEach((it) => {
    if (!atdFila.some((x) => x.chave === it.chave)) { atdFila.push({ ...it, guardado: true }); atdEnvioSoma(it.id); }
  });
  atdEnviarFila();
}

function atdAvisoEnvio(problema) {
  const av = document.getElementById("atd-aviso-envio");
  if (av) av.classList.toggle("hidden", !problema);
}

// ---------- carregar / desenhar ----------
async function carregarMeusAtendimentos() {
  const raiz = document.getElementById("sx-meus-atendimentos");
  atdAoVivo();
  if (!raiz.childElementCount) raiz.appendChild(el("div", { class: "px-carregando" }, "Abrindo seus atendimentos…"));
  const [l, a, u] = await Promise.all([
    sb.from("atendimentos_gravacoes").select("id, criado_em, vendedor, cliente, tipo, resultado, origem, canais, arquivo_nome, pasta, segmentos, partes, tamanho_bytes, duracao_seg, status, nota, mime, extensao, erro, analisado_em, audio_apagado_em, auditoria_id, criterios:analise->criterios")
      .order("criado_em", { ascending: false }).limit(300),
    sb.rpc("atd_eu"),
    sb.auth.getUser(),
  ]);
  if (l.error) {
    raiz.innerHTML = "";
    raiz.appendChild(el("div", { class: "empty-state" }, "Não foi possível carregar os atendimentos: " + l.error.message));
    return;
  }
  atdDados = {
    lista: l.data,
    eu: a.error ? null : a.data || null,
    uid: (u.data && u.data.user ? u.data.user.id : null) || (atdDados && atdDados.uid) || null,
    filtro: atdDados ? atdDados.filtro : "",
  };
  desenharMeusAtendimentos(raiz);
  atdRetomarGuardados();
}

function atdMudou() {
  clearTimeout(atdRecarregar);
  atdRecarregar = setTimeout(() => {
    const raiz = document.getElementById("sx-meus-atendimentos");
    if (raiz && !raiz.classList.contains("hidden") && raiz.childElementCount) carregarMeusAtendimentos();
  }, 600);
}
function atdAoVivo() {
  if (atdCanal) return;
  atdCanal = sb.channel("meus-atendimentos")
    .on("postgres_changes", { event: "*", schema: "public", table: "atendimentos_gravacoes" }, () => atdMudou())
    .subscribe();
}

function desenharMeusAtendimentos(raiz) {
  const { lista, eu } = atdDados;
  const ehGestao = lista.some((g) => g.vendedor !== eu) || !eu;
  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "px-topo" }, [
    el("div", {}, [
      el("h1", {}, "Meus atendimentos"),
      el("p", { class: "px-sub" }, eu
        ? "Grave ou envie o áudio dos seus atendimentos e fechamentos. A análise de cada um aparece aqui."
        : "Gravações de atendimentos e fechamentos enviadas pelos vendedores."),
    ]),
    el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => carregarMeusAtendimentos() }, "↻ Atualizar"),
  ]));
  if (eu) raiz.appendChild(el("div", { id: "atd-acao" }));
  raiz.appendChild(el("div", { id: "atd-aviso-envio", class: "atd-aviso hidden" }, "📶 Sem conexão no momento — o áudio está guardado neste aparelho e sobe sozinho quando a internet voltar. Não apague os dados do navegador."));

  // resumo
  const minhas = eu ? lista.filter((g) => g.vendedor === eu && g.status !== "gravando") : [];
  if (eu && minhas.length) {
    const mes = new Date(); mes.setDate(1); mes.setHours(0, 0, 0, 0);
    const doMes = minhas.filter((g) => new Date(g.criado_em) >= mes);
    const atd = doMes.filter((g) => g.tipo === "atendimento"), fch = doMes.filter((g) => g.tipo === "fechamento");
    raiz.appendChild(el("div", { class: "atd-kpis" }, [
      atdKpi("Gravações no mês", String(doMes.length)),
      atdKpi("Atendimentos", atd.length ? `${atd.filter((g) => g.resultado === "documentacao").length} de ${atd.length} com documentação` : "—"),
      atdKpi("Fechamentos", fch.length ? `${fch.filter((g) => g.resultado === "vendeu").length} de ${fch.length} vendidos` : "—"),
    ]));
  }

  // evolução (vendedor) / padrões (gestão)
  const base = ehGestao ? lista.filter((g) => !atdDados.filtro || g.vendedor === atdDados.filtro) : lista.filter((g) => g.vendedor === eu);
  const blocoAnalises = atdPainelAnalises(base, ehGestao);
  if (blocoAnalises) raiz.appendChild(blocoAnalises);

  // lista
  const vendedores =[...new Set(lista.map((g) => g.vendedor))].sort();
  const cab = el("div", { class: "atd-lista-cab" }, [el("h2", { class: "atd-h2" }, eu && !ehGestao ? "Minhas gravações" : "Gravações")]);
  if (ehGestao && vendedores.length > 1) {
    const sel = el("select", { class: "ap-input atd-filtro", "aria-label": "Filtrar por vendedor" },
      [el("option", { value: "" }, "Todos os vendedores"), ...vendedores.map((n) => el("option", { value: n }, n))]);
    sel.value = atdDados.filtro;
    sel.addEventListener("change", () => { atdDados.filtro = sel.value; desenharMeusAtendimentos(raiz); });
    cab.appendChild(sel);
  }
  raiz.appendChild(cab);
  const visiveis = lista.filter((g) => (!atdDados.filtro || g.vendedor === atdDados.filtro) && !(atdRec && atdRec.id === g.id));
  if (!visiveis.length) {
    raiz.appendChild(el("div", { class: "empty-state" }, eu ? "Nenhuma gravação ainda. Use “Gravar agora” no próximo atendimento 🎙️" : "Nenhuma gravação enviada ainda."));
  } else {
    // sem tipo ainda (incompleta ou enviando) fica em cima; o resto em duas colunas: atendimento e fechamento
    const semTipo = visiveis.filter((g) => !g.tipo);
    if (semTipo.length) raiz.appendChild(el("div", { class: "atd-lista atd-pendentes" }, semTipo.map((g) => atdLinha(g, ehGestao))));
    const coluna = (tipo, titulo, vazio) => {
      const itens = visiveis.filter((g) => g.tipo === tipo);
      return el("div", { class: "atd-coluna" }, [
        el("div", { class: "atd-coluna-cab t-" + tipo }, [el("span", {}, titulo), el("span", { class: "atd-coluna-qtd" }, String(itens.length))]),
        itens.length ? el("div", { class: "atd-lista" }, itens.map((g) => atdLinha(g, ehGestao))) : el("div", { class: "atd-coluna-vazia" }, vazio),
      ]);
    };
    raiz.appendChild(el("div", { class: "atd-colunas" }, [
      coluna("atendimento", "Atendimentos", "Nenhum atendimento gravado."),
      coluna("fechamento", "Fechamentos", "Nenhum fechamento gravado."),
    ]));
  }
  raiz.appendChild(el("p", { class: "atd-rodape" }, "🧠 Cada gravação é analisada em poucos minutos depois de enviada: notas por etapa, o que foi bem, o que pode melhorar e como falar."));
  atdPintarRec();
}

const atdKpi = (rot, val) => el("div", { class: "atd-kpi" }, [el("div", { class: "atd-kpi-rot" }, rot), el("div", { class: "atd-kpi-val" }, val)]);

function atdLinha(g, mostrarVendedor) {
  const meu = g.vendedor === atdDados.eu;
  const incompleta = g.status === "gravando";
  const naFila = atdNaFila(g.id);
  const formEnvio = naFila ? atdFormGuardado(g.id) : null;
  const info = [
    g.duracao_seg ? "⏱ " + atdDuracao(g.duracao_seg) : null,
    g.tamanho_bytes ? atdMb(g.tamanho_bytes) : null,
    g.origem === "arquivo" ? "📁 arquivo" : g.canais ? "💻 chamada" : "🎙️ gravado",
  ].filter(Boolean).join(" · ");
  const acoes = [];
  if (g.partes > 0 && !g.audio_apagado_em) acoes.push(el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: (ev) => atdOuvir(g, ev.currentTarget) }, "▶ Ouvir"));
  if (g.audio_apagado_em) acoes.push(el("span", { class: "atd-item-info", title: "O áudio é apagado 7 dias depois da análise para economizar espaço. A análise e a transcrição continuam aqui." }, "🗄 áudio apagado após 7 dias"));
  if (meu && incompleta && g.partes > 0 && !naFila) acoes.push(el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => atdFormulario(g.id, null) }, "Concluir"));
  if (meu && g.status === "aguardando") acoes.push(el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => atdFormulario(g.id, g) }, "✏️ Editar"));
  if (g.status === "pronta") acoes.unshift(el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => atdVerAnalise(g) }, "📋 Ver análise"));
  if (g.status === "erro" && (meu || perms.adm || perms.fin)) acoes.push(el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => atdReanalisar(g) }, "↻ Analisar de novo"));
  if (meu && atdPodeJuntar(g) && atdDados.lista.some((x) => x.id !== g.id && atdPodeJuntar(x))) acoes.push(el("button", { type: "button", class: "btn btn-secondary btn-sm", title: "Juntar com outra gravação sua (conversa dividida em mais de uma gravação)", onclick: () => atdJuntar(g) }, "🔗 Juntar"));
  if (meu && (incompleta || g.status === "aguardando" || g.status === "erro")) acoes.push(el("button", { type: "button", class: "btn btn-secondary btn-sm atd-apagar", title: "Descartar gravação", "aria-label": "Descartar gravação", onclick: () => atdDescartar(g) }, "🗑"));
  return el("div", { class: "atd-item" + (incompleta ? " incompleta" : "") }, [
    el("div", { class: "atd-item-topo" }, [
      el("div", { class: "atd-item-quem" }, [
        el("div", { class: "atd-item-cliente" }, g.cliente || (formEnvio && formEnvio.cliente) || (incompleta ? "Gravação sem dados" : "—")),
        el("div", { class: "atd-item-data" }, [atdDataHora(g.criado_em), mostrarVendedor ? " · " + g.vendedor : ""].join("")),
      ]),
      g.status === "pronta" && g.nota != null
        ? el("span", { class: "atd-nota " + atdNotaClasse(g.nota), title: "Nota geral da análise" }, atdNotaTxt(g.nota))
        : el("span", { class: "atd-status s-" + g.status, "data-atd-envio": naFila ? g.id : null }, naFila ? atdEnvioTxt(g.id) : ATD_STATUS[g.status] || g.status),
    ]),
    el("div", { class: "atd-item-tags" }, [
      g.tipo ? el("span", { class: "atd-tag t-" + g.tipo }, ATD_TIPOS[g.tipo]) : null,
      g.resultado ? el("span", { class: "atd-tag " + (ATD_RES_OK.has(g.resultado) ? "r-ok" : "r-nao") }, (ATD_RES_OK.has(g.resultado) ? "✓ " : "✕ ") + ATD_RES_TXT[g.resultado]) : null,
      el("span", { class: "atd-item-info" }, info),
    ]),
    incompleta && meu && !naFila ? el("div", { class: "atd-item-alerta" }, g.partes > 0
      ? "A gravação não foi concluída. Toque em “Concluir” para informar o cliente e enviar, ou descarte."
      : "Nenhum áudio chegou desta gravação. Pode descartar.") : null,
    g.status === "erro" && g.erro ? el("div", { class: "atd-item-alerta" }, "⚠️ " + g.erro) : null,
    g.status === "pronta" && g.nota == null ? el("div", { class: "atd-item-info" }, "Sem nota: a gravação não tinha conversa suficiente para avaliar.") : null,
    acoes.length ? el("div", { class: "atd-item-acoes" }, acoes) : null,
    el("div", { class: "atd-player" }),
  ]);
}

// ---------- área de ação (gravar / enviar / gravando) ----------
function atdPintarRec() {
  const box = document.getElementById("atd-acao");
  atdPilula();
  if (!box) return;
  box.innerHTML = "";
  if (!atdRec) {
    box.appendChild(el("div", { class: "atd-acao" }, [
      el("div", { class: "atd-botoes" }, [
        el("button", { type: "button", class: "atd-grande gravar", onclick: () => atdEscolherModo() }, [
          el("span", { class: "atd-grande-ic" }, "🎙️"), el("span", { class: "atd-grande-txt" }, "Gravar agora"),
          el("span", { class: "atd-grande-sub" }, "presencial ou chamada no computador"),
        ]),
        el("button", { type: "button", class: "atd-grande enviar", onclick: () => atdEscolherArquivo() }, [
          el("span", { class: "atd-grande-ic" }, "📁"), el("span", { class: "atd-grande-txt" }, "Enviar arquivo"),
          el("span", { class: "atd-grande-sub" }, "áudio ou vídeo já gravado"),
        ]),
      ]),
      el("p", { class: "atd-dica" }, "Avise o cliente que o atendimento está sendo gravado. No celular, deixe esta tela aberta e não bloqueie o aparelho durante a gravação (de preferência, na tomada)."),
    ]));
    return;
  }
  const r = atdRec;
  const enviados = r.partesEnviadas();
  const fila = atdNaFila(r.id);
  const estado = r.estado; // gravando | pausado | interrompido | parando
  box.appendChild(el("div", { class: "atd-rec " + estado }, [
    el("div", { class: "atd-rec-topo" }, [
      el("span", { class: "atd-rec-ponto", "aria-hidden": "true" }),
      el("span", { class: "atd-rec-estado" }, estado === "gravando" ? "Gravando" : estado === "pausado" ? "Pausado" : estado === "parando" ? "Finalizando…" : "Gravação interrompida"),
      el("span", { class: "atd-rec-tempo", id: "atd-rec-tempo" }, atdDuracao(r.segundos())),
    ]),
    el("div", { class: "atd-rec-modo" }, r.modo === "chamada" ? "💻 Chamada no computador (tela + microfone)" : "🎙️ Microfone deste aparelho" + (r.audio && r.audio.vu && r.audio.vu[0] && r.audio.vu[0].nome ? ": " + r.audio.vu[0].nome : "")),
    r.audio && r.audio.vu && estado !== "interrompido" ? el("div", { class: "atd-vu" + (estado === "gravando" ? "" : " parado") }, r.audio.vu.map((v, i) =>
      el("div", { class: "atd-vu-linha" + (v.mudo ? " mudo" : "") }, [
        el("span", { class: "atd-vu-rot" }, v.rot),
        el("div", { class: "atd-vu-trilho", role: "meter", "aria-label": "Volume: " + v.rot }, [el("div", { class: "atd-vu-barra", id: "atd-vu-" + i, style: "width:" + Math.round(v.nivel * 100) + "%" })]),
        el("span", { class: "atd-vu-estado" }, v.mudo ? "sem som" : estado === "gravando" ? "captando" : "—"),
      ]))) : null,
    ...(r.audio && r.audio.vu && estado === "gravando" ? r.audio.vu.filter((v) => v.mudo).map((v) =>
      el("div", { class: "atd-rec-alerta forte" }, v.rot === "Cliente"
        ? "🔇 Sem som da chamada há mais de " + ATD_SEM_SOM_SEG + " segundos. Se o cliente está falando, a gravação NÃO está captando: confira se o áudio da chamada está ligado e se você marcou “Compartilhar áudio” ao escolher a tela."
        : v.semSinal
          ? "🔇 O microfone não está mandando som nenhum" + (v.nome ? " (" + v.nome + ")" : "") + ". A gravação está ficando MUDA. Confira: botão de mudo do fone ou do notebook, se o microfone certo está escolhido no navegador (cadeado ao lado do endereço → Microfone) e, no Windows, Configurações → Privacidade → Microfone. Fale algo e veja se a barra se mexe; se não mexer, cancele e grave pelo celular."
          : "🔇 Sem som no microfone há mais de " + ATD_SEM_SOM_SEG + " segundos. Se alguém está falando, a gravação NÃO está captando: confira se o microfone não está no mudo, se é o aparelho certo e se o navegador tem permissão. Fale algo e veja se a barra se mexe.")) : []),
    estado === "interrompido"
      ? el("div", { class: "atd-rec-alerta" }, "A gravação parou: " + (r.motivo || "o aparelho parou o microfone") + ". O que já foi gravado está salvo. Toque em “Continuar gravando” ou finalize.")
      : el("div", { class: "atd-rec-alerta leve" }, r.modo === "chamada" ? "Mantenha a chamada e esta aba abertas até finalizar." : "⚠️ Não bloqueie a tela nem troque de app até finalizar."),
    el("div", { class: "atd-rec-envio" }, `☁️ ${enviados} ${enviados === 1 ? "pedaço salvo" : "pedaços salvos"} na nuvem${fila ? ` · ${fila} na fila` : ""}`),
    el("div", { class: "atd-rec-botoes" }, [
      estado === "gravando" ? el("button", { type: "button", class: "btn btn-secondary", onclick: () => atdPausar() }, "⏸ Pausar") : null,
      estado === "pausado" ? el("button", { type: "button", class: "btn btn-secondary", onclick: () => atdRetomar() }, "▶ Continuar") : null,
      estado === "interrompido" ? el("button", { type: "button", class: "btn btn-secondary", onclick: () => atdContinuarInterrompida() }, "🎙️ Continuar gravando") : null,
      estado !== "parando" ? el("button", { type: "button", class: "btn btn-primary atd-parar", onclick: () => atdFinalizarGravacao() }, "⏹ Finalizar") : null,
      estado !== "parando" ? el("button", { type: "button", class: "btn btn-secondary atd-apagar", onclick: () => atdCancelarGravacao() }, "Cancelar") : null,
    ]),
  ]));
}

// indicador fixo enquanto grava (o vendedor pode navegar por outras abas do sistema)
function atdPilula() {
  let p = document.getElementById("atd-pilula");
  const raiz = document.getElementById("sx-meus-atendimentos");
  const naAba = raiz && !raiz.classList.contains("hidden");
  if (!atdRec || naAba) { if (p) p.remove(); return; }
  if (!p) {
    p = el("button", { type: "button", id: "atd-pilula", class: "atd-pilula", onclick: () => abrir("negocios", "meusatendimentos") });
    document.body.appendChild(p);
  }
  // só uma bolinha vermelha (piscando enquanto grava); o tempo aparece ao passar o mouse
  const gravando = atdRec.estado === "gravando";
  const semSom = gravando && atdSemSom();
  p.classList.toggle("parado", !gravando);
  const parou = atdRec.estado === "interrompido";
  p.classList.toggle("sem-som", semSom || parou);
  p.classList.toggle("interrompida", parou);
  const dica = parou ? "⚠️ A GRAVAÇÃO PAROU — toque para voltar e continuar" : ((semSom ? "🔇 SEM SOM — a gravação não está captando! " : gravando ? "Gravando " : "Gravação pausada · ") + atdDuracao(atdRec.segundos()) + " — toque para voltar");
  p.title = dica;
  p.setAttribute("aria-label", dica);
}

// ---------- gravação ----------
function atdMimeGravacao() {
  const op = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm", "audio/aac"];
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of op) if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}
const atdExtDe = (mime) => (/mp4|aac/.test(mime) ? "m4a" : /ogg/.test(mime) ? "ogg" : "webm");

function atdEscolherModo() {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast("Este navegador não grava áudio. Use o Chrome (ou o Safari atualizado) ou envie o arquivo.");
    return;
  }
  if (atdCelular()) { atdComecar("mic"); return; }
  const fechar = atdModal("Como vai ser o atendimento?", "Escolha de onde vem o áudio", [
    el("div", { class: "atd-modos" }, [
      el("button", { type: "button", class: "atd-modo", onclick: () => { fechar(); atdComecar("mic"); } }, [
        el("span", { class: "atd-modo-ic" }, "🎙️"),
        el("span", {}, [el("strong", {}, "Presencial / microfone"), el("small", {}, "Grava o que o microfone deste computador escuta (cliente na sua frente ou ligação no viva-voz).")]),
      ]),
      el("button", { type: "button", class: "atd-modo", onclick: () => { fechar(); atdComecar("chamada"); } }, [
        el("span", { class: "atd-modo-ic" }, "💻"),
        el("span", {}, [el("strong", {}, "Chamada no computador"), el("small", {}, "WhatsApp Desktop/Web, Meet, Zoom… Na próxima tela, escolha a janela/aba da chamada (ou a tela inteira) e ative “Compartilhar áudio”.")]),
      ]),
    ]),
  ]);
}

async function atdPegarAudio(modo) {
  const micReq = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
  if (modo === "mic") {
    const mic = await navigator.mediaDevices.getUserMedia(micReq);
    return { stream: mic, fontes: [mic], canais: null, bits: 48000, vigiar: mic.getAudioTracks() };
  }
  const tela = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: "include" });
  if (!tela.getAudioTracks().length) {
    tela.getTracks().forEach((t) => t.stop());
    throw new Error("O áudio da chamada não foi compartilhado. Tente de novo e marque “Compartilhar áudio” (ou “Compartilhar áudio do sistema”).");
  }
  let mic;
  try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) { tela.getTracks().forEach((t) => t.stop()); throw e; }
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try { await ctx.resume(); } catch (e) { /* já ativo */ }
  const junta = ctx.createChannelMerger(2);
  ctx.createMediaStreamSource(mic).connect(junta, 0, 0);                                        // esquerda: vendedor
  ctx.createMediaStreamSource(new MediaStream(tela.getAudioTracks())).connect(junta, 0, 1);    // direita: cliente
  const destino = ctx.createMediaStreamDestination();
  destino.channelCount = 2;
  junta.connect(destino);
  return { stream: destino.stream, fontes: [mic, tela], ctx, canais: "vendedor_esq_cliente_dir", bits: 64000, vigiar: [...mic.getAudioTracks(), ...tela.getAudioTracks(), ...tela.getVideoTracks()] };
}

async function atdComecar(modo) {
  if (atdRec) return;
  const mime = atdMimeGravacao();
  if (mime === null) { showToast("Este navegador não grava áudio."); return; }
  let audio;
  try {
    audio = await atdPegarAudio(modo);
  } catch (e) {
    const negou = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
    showToast(negou ? "Permissão negada. Libere o microfone para este site nas configurações do navegador." : (e.message || "Não foi possível acessar o microfone."));
    return;
  }
  const ext = atdExtDe(mime);
  const { data: id, error } = await sb.rpc("atd_criar", { p_origem: "gravacao", p_mime: mime || null, p_extensao: ext, p_canais: audio.canais });
  if (error) { atdSoltar(audio); showToast("Não foi possível iniciar: " + error.message); return; }
  atdRec = {
    uid: await atdUid(),
    id, modo, mime, ext, canais: audio.canais, seg: 0, partes: 0, bytes: 0,
    acumulado: 0, desde: null, estado: "gravando", audio: null, rec: null, wake: null, relogio: null,
    segundos() { return this.acumulado + (this.desde ? (Date.now() - this.desde) / 1000 : 0); },
    partesEnviadas() { return this.partes - atdNaFila(this.id); },
  };
  atdNovoSegmento(audio);
  atdRec.relogio = setInterval(() => {
    const t = document.getElementById("atd-rec-tempo");
    if (t && atdRec) t.textContent = atdDuracao(atdRec.segundos());
    atdPilula();
    atdGirarSegmento();
  }, 1000);
  atdTelaAcesa(true);
  desenharMeusAtendimentos(document.getElementById("sx-meus-atendimentos"));
  showToast("Gravando 🎙️");
}

function atdNovoSegmento(audio) {
  const r = atdRec;
  r.seg += 1;
  r.audio = audio;
  atdMedidorLigar(audio);
  let idx = 0;
  const seg = r.seg;
  const opcoes = { audioBitsPerSecond: audio.bits };
  if (r.mime) opcoes.mimeType = r.mime;
  const rec = new MediaRecorder(audio.stream, opcoes);
  r.rec = rec;
  rec.ondataavailable = (ev) => {
    if (!ev.data || !ev.data.size || !atdRec || atdRec.id !== r.id) return;
    idx += 1;
    r.partes += 1;
    r.bytes += ev.data.size;
    const caminho = `${r.uid || atdDados.uid}/${r.id}/${String(seg).padStart(2, "0")}-${String(idx).padStart(4, "0")}.${r.ext}`;
    atdEnfileirar({ chave: `${r.id}/${caminho}`, id: r.id, caminho, blob: ev.data, tipo: (r.mime || ev.data.type || "").split(";")[0] || "application/octet-stream",
      prog: { seg, partes: r.partes, bytes: r.bytes, dur: r.segundos() } }, true);
    atdPintarRec();
  };
  rec.onerror = (ev) => { if (r.rec === rec) atdInterrompida("o gravador do navegador deu erro" + (ev && ev.error && ev.error.name ? " (" + ev.error.name + ")" : "")); };
  // o celular derruba o microfone ao bloquear a tela / trocar de app; no computador, "parar compartilhamento"
  audio.vigiar.forEach((t) => t.addEventListener("ended", () => { if (r.audio === audio) atdInterrompida(t.kind === "video" ? "o compartilhamento de tela foi encerrado" : "o navegador encerrou o microfone"); }));
  rec.start(ATD_PARTE_SEG * 1000);
  if (!r.desde) r.desde = Date.now();
  r.segIni = r.segundos();
  r.estado = "gravando";
}

// a cada ATD_SEG_MAX de gravação, fecha o arquivo e começa outro (cada parte fica abaixo do limite da transcrição)
function atdGirarSegmento() {
  const r = atdRec;
  if (!r || r.girando || r.estado !== "gravando" || !r.audio || !r.rec || r.rec.state !== "recording") return;
  if (r.segundos() - (r.segIni || 0) < ATD_SEG_MAX) return;
  r.girando = true;
  const velho = r.rec;
  try {
    atdNovoSegmento(r.audio);          // o novo já está gravando antes de parar o antigo (sem buraco no áudio)
    velho.onerror = null;
    velho.stop();
  } catch (e) { /* segue no gravador atual */ }
  r.girando = false;
}

// ---------- medidor de volume ----------
// Mostra ao vendedor se o som está chegando e avisa quando fica em silêncio (microfone mudo, aparelho errado,
// chamada compartilhada sem áudio). Só escuta o nível; não altera o que é gravado.
function atdMedidorLigar(audio) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || audio.vu) return;
    const ctx = audio.ctx || new AC();
    if (!audio.ctx) audio.ctxMedidor = ctx;
    if (ctx.resume) ctx.resume().catch(() => {});
    const rotulos = audio.fontes.length > 1 ? ["Você", "Cliente"] : ["Microfone"];
    audio.vu = audio.fontes.map((fonte, i) => {
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(new MediaStream(fonte.getAudioTracks())).connect(an);
      const faixa = fonte.getAudioTracks()[0];
      return { rot: rotulos[i] || "Áudio", nome: (faixa && faixa.label) || "", an, buf: new Float32Array(an.fftSize), nivel: 0, ultimoSom: Date.now(), ultimoSinal: Date.now(), mudo: false, semSinal: false };
    });
    audio.vuTimer = setInterval(() => atdMedidorLer(audio), 120);
  } catch (e) { audio.vu = null; }
}
function atdMedidorLer(audio) {
  const r = atdRec;
  if (!r || r.audio !== audio || !audio.vu) return;
  const gravando = r.estado === "gravando";
  let mudou = false;
  audio.vu.forEach((v, i) => {
    v.an.getFloatTimeDomainData(v.buf);
    let pico = 0;
    for (let k = 0; k < v.buf.length; k++) { const a = Math.abs(v.buf[k]); if (a > pico) pico = a; }
    const db = 20 * Math.log10(pico || 1e-7);
    const alvo = gravando ? Math.max(0, Math.min(1, (db + 60) / 54)) : 0; // -60 dB = vazio, -6 dB = cheio
    v.nivel = alvo > v.nivel ? alvo : Math.max(alvo, v.nivel - 0.07);
    if (pico >= ATD_SOM_MIN || !gravando) v.ultimoSom = Date.now();
    if (pico >= ATD_SINAL_MIN || !gravando) v.ultimoSinal = Date.now();
    // sem sinal nenhum (microfone mudo, desligado ou aparelho errado) avisa rápido; silêncio comum, só depois de 20 s
    v.semSinal = gravando && Date.now() - v.ultimoSinal > ATD_SEM_SINAL_SEG * 1000;
    const mudo = gravando && (v.semSinal || Date.now() - v.ultimoSom > ATD_SEM_SOM_SEG * 1000);
    if (mudo !== v.mudo) {
      v.mudo = mudo;
      mudou = true;
      if (mudo) {
        showToast(v.rot === "Cliente" ? "🔇 A gravação não está captando o som da chamada!" : "🔇 A gravação não está captando o som do microfone!");
        try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (e) { /* sem vibração */ }
      }
    }
    const barra = document.getElementById("atd-vu-" + i);
    if (barra) barra.style.width = Math.round(v.nivel * 100) + "%";
  });
  if (mudou) atdPintarRec();
}
const atdSemSom = () => !!(atdRec && atdRec.audio && atdRec.audio.vu && atdRec.audio.vu.some((v) => v.mudo));

function atdSoltar(audio) {
  if (!audio) return;
  clearInterval(audio.vuTimer);
  if (audio.ctxMedidor) audio.ctxMedidor.close().catch(() => {});
  audio.vu = null;
  audio.fontes.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  if (audio.ctx) audio.ctx.close().catch(() => {});
}
function atdPararGravador() {
  const r = atdRec;
  return new Promise((resolve) => {
    if (!r || !r.rec || r.rec.state === "inactive") { resolve(); return; }
    r.rec.addEventListener("stop", () => setTimeout(resolve, 50), { once: true });
    try { r.rec.stop(); } catch (e) { resolve(); }
  });
}
function atdCongelarTempo() {
  if (atdRec && atdRec.desde) { atdRec.acumulado += (Date.now() - atdRec.desde) / 1000; atdRec.desde = null; }
}

async function atdInterrompida(motivo) {
  const r = atdRec;
  if (!r || r.estado === "interrompido" || r.estado === "parando" || r.recuperando) return;
  atdCongelarTempo();
  r.estado = "interrompido";
  r.motivo = motivo || "o microfone parou";
  await atdPararGravador();
  atdSoltar(r.audio);
  r.audio = null;
  // gravação pelo microfone: tenta voltar sozinha (o navegador não pede clique quando a permissão já foi dada)
  r.quedas = (r.quedas || 0) + 1;
  if (r.modo === "mic" && r.quedas <= 5 && atdRec === r) {
    r.recuperando = true;
    try {
      const audio = await atdPegarAudio("mic");
      if (atdRec === r && r.estado === "interrompido") {
        atdNovoSegmento(audio);
        atdTelaAcesa(true);
        r.recuperando = false;
        atdPintarRec();
        showToast("O microfone caiu por um instante e a gravação continuou sozinha 🎙️");
        return;
      }
      atdSoltar(audio);
    } catch (e) { /* não deu: fica interrompida e avisa */ }
    r.recuperando = false;
  }
  atdPintarRec();
  // avisa em qualquer tela do sistema: a gravação parou e precisa de um clique para voltar
  showToast("⚠️ A gravação PAROU (" + r.motivo + "). Volte em Meus atendimentos e toque em “Continuar gravando”. O que já foi gravado está salvo.");
  try { tocarSom(); if (navigator.vibrate) navigator.vibrate([400, 200, 400]); } catch (e) { /* aviso sonoro é opcional */ }
}
async function atdContinuarInterrompida() {
  if (!atdRec) return;
  try {
    const audio = await atdPegarAudio(atdRec.modo);
    atdNovoSegmento(audio);
    atdTelaAcesa(true);
    atdPintarRec();
  } catch (e) {
    showToast(e.message || "Não foi possível voltar a gravar.");
  }
}
function atdPausar() {
  const r = atdRec;
  if (!r || !r.rec || r.rec.state !== "recording") return;
  r.rec.pause();
  atdCongelarTempo();
  r.estado = "pausado";
  atdPintarRec();
}
function atdRetomar() {
  const r = atdRec;
  if (!r || !r.rec || r.rec.state !== "paused") return;
  r.rec.resume();
  r.desde = Date.now();
  r.estado = "gravando";
  atdPintarRec();
}

async function atdEncerrar() {
  const r = atdRec;
  atdCongelarTempo();
  r.estado = "parando";
  atdPintarRec();
  await atdPararGravador();
  atdSoltar(r.audio);
  clearInterval(r.relogio);
  atdTelaAcesa(false);
}
async function atdFinalizarGravacao() {
  const r = atdRec;
  if (!r) return;
  await atdEncerrar();
  const id = r.id, partes = r.partes;
  atdRec = null;
  atdPilula();
  if (!partes) {
    await sb.rpc("atd_descartar", { p_id: id });
    showToast("Nada foi gravado.");
    carregarMeusAtendimentos();
    return;
  }
  desenharMeusAtendimentos(document.getElementById("sx-meus-atendimentos"));
  atdFormulario(id, null);
}
async function atdCancelarGravacao() {
  if (!atdRec || !confirm("Cancelar e apagar esta gravação?")) return;
  const id = atdRec.id;
  await atdEncerrar();
  atdRec = null;
  await atdApagarTudo(id);
  showToast("Gravação cancelada.");
  carregarMeusAtendimentos();
}

// mantém a tela acesa durante a gravação (navegadores atuais)
async function atdTelaAcesa(ligar) {
  try {
    if (!ligar) { if (atdRec && atdRec.wake) await atdRec.wake.release(); return; }
    if (atdRec && "wakeLock" in navigator && document.visibilityState === "visible") atdRec.wake = await navigator.wakeLock.request("screen");
  } catch (e) { /* sem wake lock: segue gravando */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !atdRec) return;
  atdTelaAcesa(true);
  // alguns celulares "silenciam" o microfone em vez de encerrar: confere ao voltar
  const t = atdRec.audio && atdRec.audio.vigiar[0];
  if (atdRec.estado === "gravando" && t && t.readyState === "ended") atdInterrompida("o navegador encerrou o microfone enquanto a tela estava fora");
  atdPintarRec();
});
window.addEventListener("beforeunload", (ev) => {
  if (atdRec || atdFila.some((x) => !x.guardado)) { ev.preventDefault(); ev.returnValue = ""; }
});

// ---------- enviar arquivo ----------
// Escolhe um ou mais arquivos. Várias partes da mesma conversa viram um único áudio, na ordem da lista.
// aoEscolher: usado pelo botão "Adicionar outra parte" do formulário (recebe os arquivos novos).
function atdEscolherArquivo(aoEscolher) {
  const input = el("input", { type: "file", multiple: "multiple", accept: "audio/*,video/*,.opus,.ogg,.oga,.m4a,.mp3,.wav,.aac,.amr,.3gp,.mp4,.webm" });
  input.addEventListener("change", () => {
    const novos = Array.from(input.files || []);
    if (!novos.length) return;
    const grande = novos.find((f) => f.size > ATD_MAX_ARQ);
    if (grande) { showToast(`Arquivo muito grande: ${grande.name} (${atdMb(grande.size)}). O limite é ${atdMb(ATD_MAX_ARQ)} — se for vídeo, envie só o áudio.`); return; }
    // ordem inicial pelo nome (os aparelhos costumam numerar ou pôr data e hora no nome); o vendedor ajusta se precisar
    novos.sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true }));
    if (typeof aoEscolher === "function") aoEscolher(novos); else atdFormulario(null, null, novos);
  });
  input.click();
}

function atdDuracaoArquivo(f) {
  return new Promise((resolve) => {
    const m = document.createElement(/^video/.test(f.type) ? "video" : "audio");
    const url = URL.createObjectURL(f);
    const fim = (v) => { URL.revokeObjectURL(url); resolve(isFinite(v) && v > 0 ? v : null); };
    m.preload = "metadata";
    m.onloadedmetadata = () => fim(m.duration);
    m.onerror = () => fim(null);
    setTimeout(() => fim(null), 8000);
    m.src = url;
  });
}

// WAV 16 bits mono
function atdWav(amostras, taxa) {
  const buf = new ArrayBuffer(44 + amostras.length * 2);
  const v = new DataView(buf);
  const txt = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  txt(0, "RIFF"); v.setUint32(4, 36 + amostras.length * 2, true); txt(8, "WAVE"); txt(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, taxa, true);
  v.setUint32(28, taxa * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); txt(36, "data"); v.setUint32(40, amostras.length * 2, true);
  for (let i = 0, o = 44; i < amostras.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, amostras[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

// Envia um ou mais arquivos como UMA gravação. Cada parte vira um "segmento" (01, 02, …) e a análise e o Drive
// juntam tudo na ordem. As partes vão como estão quando todas são do mesmo formato aceito e pequenas; senão,
// todas são convertidas aqui para WAV leve (16 kHz mono, blocos de 5 min), o que também deixa o formato igual.
async function atdEnviarArquivo(entrada, dados, botao) {
  const info = [].concat(entrada).map((f) => {
    const ext = ((f.name.split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin").slice(0, 8);
    // vídeo (mp4, mov, gravação de tela): a transcrição costuma recusar o arquivo como está, então sempre extrai o áudio
    const video = (f.type || "").startsWith("video/") || ["mp4", "mov", "mpeg", "mkv", "avi", "3gp"].includes(ext);
    return { f, ext, direto: !video && f.size <= ATD_ARQ_DIRETO && ATD_ARQ_ACEITOS.has(ext) };
  });
  const varias = info.length > 1;
  const direto = info.every((x) => x.direto && x.ext === info[0].ext);
  const ext = direto ? info[0].ext : "wav";
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!direto && !AC) throw new Error("Este navegador não consegue preparar esse arquivo. Use o Chrome no computador.");
  const uidEnvio = await atdUid();
  if (!uidEnvio) throw new Error("Sua sessão expirou. Atualize a página, entre de novo e reenvie.");
  const nomes = info.map((x) => x.f.name).join(" + ").slice(0, 300);
  const { data: id, error } = await sb.rpc("atd_criar", { p_origem: "arquivo", p_mime: direto ? (info[0].f.type || null) : "audio/wav", p_extensao: ext, p_arquivo_nome: nomes });
  if (error) throw error;
  atdFinalizandoAqui.add(id);
  const pad = (v, t) => String(v).padStart(t, "0");
  let seg = 0, partes = 0, bytes = 0;
  const enfileirar = (blob, tipo, numSeg, numPedaco, dur) => {
    partes++;
    bytes += blob.size;
    const caminho = `${uidEnvio}/${id}/${pad(numSeg, 2)}-${pad(numPedaco, 4)}.${ext}`;
    // o arquivo continua no aparelho: não guarda cópia, só a fila em memória
    atdEnfileirar({ chave: `${id}/${caminho}`, id, caminho, blob, tipo, prog: { seg: numSeg, partes, bytes, dur } }, false);
  };
  try {
    if (direto) {
      const durs = await Promise.all(info.map((x) => atdDuracaoArquivo(x.f)));
      const durTotal = durs.every((d) => d) ? durs.reduce((a, d) => a + d, 0) : null;
      for (const x of info) {
        seg++;
        const pedacos = Math.max(1, Math.ceil(x.f.size / ATD_PEDACO_ARQ));
        for (let k = 0; k < pedacos; k++) enfileirar(x.f.slice(k * ATD_PEDACO_ARQ, Math.min(x.f.size, (k + 1) * ATD_PEDACO_ARQ)), "application/octet-stream", seg, k + 1, durTotal);
      }
    } else {
      let durTotal = 0;
      for (let p = 0; p < info.length; p++) {
        botao.textContent = varias ? `Preparando o áudio… parte ${p + 1} de ${info.length}` : "Preparando o áudio…";
        // uma parte por vez, para não ocupar memória demais em áudios longos
        const ctx = new AC({ sampleRate: 16000 });
        let audio;
        try { audio = await ctx.decodeAudioData(await info[p].f.arrayBuffer()); }
        catch (e) { throw new Error((varias ? `Não consegui ler a parte ${p + 1} (${info[p].f.name}). ` : "Não consegui ler esse arquivo aqui. ") + "Tente pelo Chrome no computador, ou envie em mp3/m4a."); }
        finally { ctx.close().catch(() => {}); }
        durTotal += audio.duration;
        const canais = [];
        for (let c = 0; c < audio.numberOfChannels; c++) canais.push(audio.getChannelData(c));
        const porParte = ATD_WAV_SEG * audio.sampleRate;
        const blocos = Math.max(1, Math.ceil(audio.length / porParte));
        for (let b = 0; b < blocos; b++) {
          const ini = b * porParte, fim = Math.min(audio.length, ini + porParte);
          const mono = new Float32Array(fim - ini);
          for (let q = ini; q < fim; q++) { let soma = 0; for (const ch of canais) soma += ch[q]; mono[q - ini] = soma / canais.length; }
          const wav = atdWav(mono, audio.sampleRate);
          seg++;
          // cada bloco de 5 min sobe em fatias de 2 MB (a análise junta as fatias do mesmo segmento)
          const fatias = Math.max(1, Math.ceil(wav.size / ATD_PEDACO_ARQ));
          for (let k = 0; k < fatias; k++) enfileirar(wav.slice(k * ATD_PEDACO_ARQ, Math.min(wav.size, (k + 1) * ATD_PEDACO_ARQ)), "audio/wav", seg, k + 1, durTotal);
        }
      }
    }
  } catch (e) {
    atdFinalizandoAqui.delete(id);
    try { await atdApagarTudo(id); } catch (e2) { /* fica como incompleta; o vendedor pode descartar */ }
    throw e;
  }
  // o envio segue em segundo plano: quando a fila esvaziar, atdFilaVazia finaliza com estes dados
  atdFormGuardado(id, dados);
  return id;
}

// ---------- formulário: cliente, tipo e resultado ----------
function atdModal(titulo, sub, corpo) {
  const fundo = el("div", { class: "modal-overlay" });
  const fechar = () => fundo.remove();
  fundo.appendChild(el("div", { class: "modal-box rp-modal", role: "dialog", "aria-label": titulo }, [
    el("div", { class: "modal-header" }, [
      el("div", {}, [el("div", { class: "modal-title" }, titulo), sub ? el("div", { class: "modal-sub" }, sub) : null]),
      el("button", { class: "icon-btn", type: "button", onclick: fechar, "aria-label": "Fechar" }, "✕"),
    ]),
    ...corpo,
  ]));
  document.body.appendChild(fundo);
  return fechar;
}

// id = gravação já criada (após gravar / concluir / editar); arquivo = envio de arquivo (cria ao confirmar)
function atdFormulario(id, atual, arquivo) {
  const arquivos = arquivo ? [].concat(arquivo) : null;
  let partesBox = null;
  if (arquivos) {
    partesBox = el("div", { class: "atd-partes" });
    const mover = (i, d) => { const t = arquivos[i]; arquivos[i] = arquivos[i + d]; arquivos[i + d] = t; pintarPartes(); };
    const pintarPartes = () => {
      partesBox.innerHTML = "";
      const total = arquivos.reduce((a, f) => a + f.size, 0);
      partesBox.appendChild(el("label", { class: "atd-rot" }, arquivos.length > 1 ? `Áudio (${arquivos.length} partes · ${atdMb(total)})` : "Áudio"));
      arquivos.forEach((f, i) => partesBox.appendChild(el("div", { class: "atd-parte" }, [
        el("span", { class: "atd-parte-n" }, String(i + 1)),
        el("div", { class: "atd-parte-info" }, [el("div", { class: "atd-parte-nome", title: f.name }, f.name), el("small", {}, atdMb(f.size))]),
        arquivos.length > 1 ? el("div", { class: "atd-parte-acoes" }, [
          el("button", { type: "button", class: "icon-btn", title: "Subir", "aria-label": "Subir parte " + (i + 1), disabled: i === 0 ? "disabled" : null, onclick: () => mover(i, -1) }, "↑"),
          el("button", { type: "button", class: "icon-btn", title: "Descer", "aria-label": "Descer parte " + (i + 1), disabled: i === arquivos.length - 1 ? "disabled" : null, onclick: () => mover(i, 1) }, "↓"),
          el("button", { type: "button", class: "icon-btn", title: "Tirar esta parte", "aria-label": "Tirar parte " + (i + 1), onclick: () => { arquivos.splice(i, 1); pintarPartes(); } }, "✕"),
        ]) : null,
      ])));
      partesBox.appendChild(el("button", { type: "button", class: "btn btn-secondary btn-sm atd-parte-mais",
        onclick: () => atdEscolherArquivo((novos) => { arquivos.push(...novos); pintarPartes(); }) }, "＋ Adicionar outra parte"));
      partesBox.appendChild(el("p", { class: "atd-dica" }, arquivos.length > 1
        ? "As partes viram um único áudio, nesta ordem. Use ↑ ↓ para ajustar."
        : "A gravação ficou dividida? Adicione as outras partes: o sistema junta tudo em um único áudio, na ordem."));
    };
    pintarPartes();
  }
  const escolha = { tipo: atual ? atual.tipo : null, resultado: atual ? atual.resultado : null };
  const erro = el("div", { class: "auth-error hidden" });
  const cliente = el("input", { type: "text", class: "ap-input", maxlength: "120", placeholder: "Nome do cliente", autocomplete: "off" });
  cliente.value = atual && atual.cliente ? atual.cliente : "";
  const tipos = el("div", { class: "atd-opcoes" });
  const resultados = el("div", { class: "atd-opcoes" });
  const rotRes = el("label", { class: "atd-rot hidden" }, "Resultado");
  const confirmar = el("button", { type: "button", class: "btn btn-primary btn-block" }, arquivo ? "Enviar gravação" : "Salvar");

  const opcao = (txt, sub, ativo, onclick, classe) => el("button", { type: "button", class: "atd-opcao" + (ativo ? " sel" : "") + (classe ? " " + classe : ""), onclick }, [el("strong", {}, txt), sub ? el("small", {}, sub) : null]);
  function pintar() {
    tipos.innerHTML = "";
    tipos.appendChild(opcao("Atendimento", "propostas, dúvidas, documentação", escolha.tipo === "atendimento", () => { if (escolha.tipo !== "atendimento") escolha.resultado = null; escolha.tipo = "atendimento"; pintar(); }));
    tipos.appendChild(opcao("Fechamento", "cliente veio para fechar o contrato", escolha.tipo === "fechamento", () => { if (escolha.tipo !== "fechamento") escolha.resultado = null; escolha.tipo = "fechamento"; pintar(); }));
    resultados.innerHTML = "";
    rotRes.classList.toggle("hidden", !escolha.tipo);
    if (escolha.tipo) ATD_RESULTADOS[escolha.tipo].forEach(([v, txt]) =>
      resultados.appendChild(opcao((ATD_RES_OK.has(v) ? "✓ " : "✕ ") + txt, null, escolha.resultado === v, () => { escolha.resultado = v; pintar(); }, ATD_RES_OK.has(v) ? "ok" : "nao")));
  }
  pintar();

  const fechar = atdModal(arquivo ? "Enviar gravação" : atual ? "Editar gravação" : "Gravação finalizada 🎉", arquivo ? "Informe o cliente e confira as partes do áudio" : "Conte como foi para a análise", [
    partesBox ? el("div", { class: "field" }, [partesBox]) : null,
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Cliente"), cliente]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Tipo"), tipos]),
    el("div", { class: "field" }, [rotRes, resultados]),
    erro, confirmar,
  ]);
  setTimeout(() => cliente.focus(), 50);

  confirmar.addEventListener("click", async () => {
    erro.classList.add("hidden");
    const dados = { cliente: cliente.value.trim(), tipo: escolha.tipo, resultado: escolha.resultado };
    if (!dados.cliente) { erro.textContent = "Informe o nome do cliente."; erro.classList.remove("hidden"); return; }
    if (!dados.tipo || !dados.resultado) { erro.textContent = "Escolha o tipo e o resultado."; erro.classList.remove("hidden"); return; }
    if (arquivos && !arquivos.length) { erro.textContent = "Adicione pelo menos um arquivo de áudio."; erro.classList.remove("hidden"); return; }
    confirmar.disabled = true;
    let gid = id;
    if (gid) atdFinalizandoAqui.add(gid);
    try {
      if (arquivo) {
        confirmar.textContent = "Preparando…";
        gid = await atdEnviarArquivo(arquivos, dados, confirmar);
      }
      if (atdNaFila(gid)) {
        // ainda subindo o áudio: guarda o formulário, fecha a janela e o envio segue em segundo plano
        // (atdFilaVazia finaliza sozinho quando o último pedaço chegar)
        atdFormGuardado(gid, dados);
        atdFinalizandoAqui.delete(gid);
        fechar();
        showToast(!navigator.onLine
          ? "Sem internet: o áudio fica guardado neste aparelho e é enviado quando a conexão voltar."
          : arquivo ? "Enviando o áudio em segundo plano. Pode continuar usando o sistema, só não feche esta página."
          : "Enviando o áudio em segundo plano. Pode continuar usando o sistema.");
        carregarMeusAtendimentos();
        return;
      }
      const { error } = await sb.rpc("atd_finalizar", { p_id: gid, p_cliente: dados.cliente, p_tipo: dados.tipo, p_resultado: dados.resultado });
      if (error) throw error;
      atdFormGuardado(gid, null);
      atdFinalizandoAqui.delete(gid);
      fechar();
      showToast(atual ? "Gravação atualizada ✅" : "Gravação enviada ✅");
      carregarMeusAtendimentos();
    } catch (e) {
      if (gid) atdFinalizandoAqui.delete(gid);
      confirmar.disabled = false;
      confirmar.textContent = arquivo ? "Enviar gravação" : "Salvar";
      erro.textContent = "Não foi possível salvar: " + (e.message || e);
      erro.classList.remove("hidden");
    }
  });
}

// ---------- ouvir / descartar ----------
async function atdArquivos(g) {
  const { data, error } = await sb.storage.from("atendimentos").list(g.pasta, { limit: 1000, sortBy: { column: "name", order: "asc" } });
  if (error) throw error;
  return (data || []).filter((x) => x.name && !x.name.startsWith(".")).map((x) => `${g.pasta}/${x.name}`).sort();
}
async function atdOuvir(g, botao) {
  const item = botao.closest(".atd-item");
  const box = item.querySelector(".atd-player");
  if (box.childElementCount) { box.innerHTML = ""; return; }
  botao.disabled = true;
  const txt = botao.textContent;
  botao.textContent = "Carregando…";
  try {
    const caminhos = await atdArquivos(g);
    if (!caminhos.length) throw new Error("nenhum áudio encontrado");
    // junta os pedaços de cada segmento (gravação retomada = mais de um segmento)
    const segs = new Map();
    for (const c of caminhos) {
      const nome = c.split("/").pop();
      const s = nome.split("-")[0];
      const { data, error } = await sb.storage.from("atendimentos").download(c);
      if (error) throw error;
      if (!segs.has(s)) segs.set(s, []);
      segs.get(s).push(data);
    }
    const tipoBase = g.origem === "arquivo" ? (g.mime || "") : (g.mime || "audio/webm").split(";")[0];
    const tipo = g.extensao === "wav" ? "audio/wav" : tipoBase;
    const video = /^video/.test(tipo);
    [...segs.entries()].forEach(([s, partes], i) => {
      const url = URL.createObjectURL(new Blob(partes, { type: tipo || undefined }));
      if (segs.size > 1) box.appendChild(el("div", { class: "atd-player-rot" }, `Parte ${i + 1}`));
      box.appendChild(el(video ? "video" : "audio", { controls: "controls", src: url, preload: "metadata", class: "atd-audio" }));
    });
  } catch (e) {
    showToast("Não foi possível abrir o áudio: " + (e.message || e));
  } finally {
    botao.disabled = false;
    botao.textContent = txt;
  }
}

async function atdApagarTudo(id) {
  // tira da fila e da cópia local, apaga os arquivos e a linha
  for (let i = atdFila.length - 1; i >= 0; i--) if (atdFila[i].id === id && i > 0) atdFila.splice(i, 1);
  const todos = (await atdIdbTodos()) || [];
  await Promise.all(todos.filter((x) => x.id === id).map((x) => atdIdbApagar(x.chave)));
  atdFormGuardado(id, null);
  const g = (atdDados.lista || []).find((x) => x.id === id);
  const pasta = g && g.pasta ? g.pasta : `${atdDados.uid}/${id}`;
  const { data } = await sb.storage.from("atendimentos").list(pasta, { limit: 1000 });
  if (data && data.length) await sb.storage.from("atendimentos").remove(data.map((x) => `${pasta}/${x.name}`));
  const { error } = await sb.rpc("atd_descartar", { p_id: id });
  if (error) throw error;
}
// ---------- juntar gravações feitas no sistema (sql/053) ----------
// Ex.: a gravação parou e o vendedor começou outra do mesmo cliente. A primeira da lista fica com tudo: as partes
// das outras são copiadas para a pasta dela, numeradas em seguida (a análise junta pela ordem dos nomes), e as
// outras são apagadas. Depois o vendedor confirma cliente/tipo/resultado e ela vai para a análise como uma só.
const atdPodeJuntar = (g) => g.vendedor === atdDados.eu && g.partes > 0 && !g.audio_apagado_em && !g.auditoria_id
  && g.status !== "processando" && !atdNaFila(g.id) && !(atdRec && atdRec.id === g.id);

function atdJuntar(g) {
  const outras = atdDados.lista.filter((x) => x.id !== g.id && atdPodeJuntar(x))
    .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
  if (!outras.length) { showToast("Não há outra gravação sua que possa ser juntada com esta."); return; }
  const ordem = [g];
  const lista = el("div", { class: "atd-juntar-lista" });
  const escolhidas = el("div", { class: "atd-partes" });
  const erro = el("div", { class: "auth-error hidden" });
  const juntar = el("button", { type: "button", class: "btn btn-primary btn-block" });
  const rotulo = (x) => `${x.cliente || "Sem nome"} · ${atdDataHora(x.criado_em)}${x.duracao_seg ? " · ⏱ " + atdDuracao(x.duracao_seg) : ""}`;
  const pintar = () => {
    lista.innerHTML = "";
    outras.forEach((x) => {
      const marcada = ordem.includes(x);
      lista.appendChild(el("label", { class: "atd-juntar-item" + (marcada ? " sel" : "") }, [
        el("input", { type: "checkbox", checked: marcada ? "" : null, onchange: (e) => {
          if (e.target.checked) ordem.push(x); else ordem.splice(ordem.indexOf(x), 1);
          ordem.sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em)); // ordem inicial: a mais antiga primeiro
          pintar();
        } }),
        el("span", {}, [el("strong", {}, x.cliente || "Sem nome"), el("small", {}, [atdDataHora(x.criado_em), x.duracao_seg ? " · ⏱ " + atdDuracao(x.duracao_seg) : "", x.status === "pronta" ? " · já analisada" : ""].join(""))]),
      ]));
    });
    escolhidas.innerHTML = "";
    escolhidas.appendChild(el("label", { class: "atd-rot" }, `Ordem do áudio (${ordem.length} ${ordem.length === 1 ? "gravação" : "gravações"})`));
    ordem.forEach((x, i) => escolhidas.appendChild(el("div", { class: "atd-parte" }, [
      el("span", { class: "atd-parte-n" }, String(i + 1)),
      el("div", { class: "atd-parte-info" }, [el("div", { class: "atd-parte-nome" }, rotulo(x)), x === g ? el("small", {}, "esta gravação") : null]),
      ordem.length > 1 ? el("div", { class: "atd-parte-acoes" }, [
        el("button", { type: "button", class: "icon-btn", title: "Subir", "aria-label": "Subir", disabled: i === 0 ? "disabled" : null, onclick: () => { [ordem[i - 1], ordem[i]] = [ordem[i], ordem[i - 1]]; pintar(); } }, "↑"),
        el("button", { type: "button", class: "icon-btn", title: "Descer", "aria-label": "Descer", disabled: i === ordem.length - 1 ? "disabled" : null, onclick: () => { [ordem[i + 1], ordem[i]] = [ordem[i], ordem[i + 1]]; pintar(); } }, "↓"),
      ]) : null,
    ])));
    juntar.disabled = ordem.length < 2;
    juntar.textContent = ordem.length < 2 ? "Marque a(s) gravação(ões) para juntar" : `🔗 Juntar ${ordem.length} gravações em uma`;
  };
  pintar();
  const fechar = atdModal("Juntar gravações", "Para quando a conversa com o cliente ficou dividida em mais de uma gravação", [
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Juntar com"), lista]),
    el("div", { class: "field" }, [escolhidas]),
    el("p", { class: "atd-dica" }, "Vira um único áudio, nesta ordem, e vai de novo para a análise como um atendimento só. As outras gravações deixam de existir separadas."),
    erro, juntar,
  ]);
  juntar.addEventListener("click", async () => {
    erro.classList.add("hidden");
    juntar.disabled = true;
    try {
      const destino = await atdJuntarExecutar(ordem, (txt) => { juntar.textContent = txt; });
      fechar();
      showToast("Gravações juntadas 🔗 Confirme os dados para enviar para a análise.");
      await carregarMeusAtendimentos();
      const base = ordem.find((x) => x.tipo && x.resultado) || ordem[0];
      atdFormulario(destino.id, { cliente: ordem.map((x) => x.cliente).find(Boolean) || "", tipo: base.tipo, resultado: base.resultado });
    } catch (e) {
      juntar.disabled = false;
      pintar();
      erro.textContent = "Não foi possível juntar: " + (e.message || e);
      erro.classList.remove("hidden");
    }
  });
}

async function atdJuntarExecutar(ordem, avisar) {
  const st = sb.storage.from("atendimentos");
  const destino = ordem[0], outras = ordem.slice(1);
  const ids = outras.map((x) => x.id);
  const { error: eP } = await sb.rpc("atd_juntar_preparar", { p_destino: destino.id, p_outras: ids });
  if (eP) throw eP;
  const copiados = [];
  let semVolta = false;
  try {
    const doDestino = await atdArquivos(destino);
    const segDe = (c) => parseInt(c.split("/").pop().split("-")[0], 10) || 0;
    let seg = doDestino.reduce((m, c) => Math.max(m, segDe(c)), 0);
    const total = { partes: destino.partes || 0, bytes: destino.tamanho_bytes || 0, dur: destino.duracao_seg || 0 };
    const deOutras = [];
    for (let k = 0; k < outras.length; k++) {
      const o = outras[k];
      const arqs = await atdArquivos(o);
      if (!arqs.length) throw new Error(`a gravação de ${o.cliente || "sem nome"} não tem áudio`);
      const novoSeg = new Map();
      for (let i = 0; i < arqs.length; i++) {
        avisar(`Juntando… gravação ${k + 2} de ${ordem.length} (${i + 1}/${arqs.length})`);
        const nome = arqs[i].split("/").pop();
        const s = segDe(arqs[i]);
        if (!novoSeg.has(s)) novoSeg.set(s, ++seg);
        const para = `${destino.pasta}/${String(novoSeg.get(s)).padStart(2, "0")}-${nome.slice(nome.indexOf("-") + 1)}`;
        const { error } = await st.copy(arqs[i], para);
        if (error) throw error;
        copiados.push(para);
      }
      deOutras.push(...arqs);
      total.partes += o.partes || 0;
      total.bytes += o.tamanho_bytes || 0;
      total.dur += o.duracao_seg || 0;
    }
    avisar("Finalizando…");
    // tudo copiado: apaga os originais das outras (precisa ser antes de as linhas delas saírem — a regra do storage
    // confere a gravação); se falhar, o arquivo só fica sem uso
    for (let i = 0; i < deOutras.length; i += 100) await st.remove(deOutras.slice(i, i + 100)).catch(() => {});
    semVolta = true; // a partir daqui as cópias são o áudio de verdade: não desfaz
    let r = null;
    for (let t = 0; t < 3; t++) {
      r = await sb.rpc("atd_juntar_concluir", { p_destino: destino.id, p_outras: ids, p_segmentos: seg,
        p_partes: total.partes, p_tamanho: total.bytes, p_duracao: Math.round(total.dur) || null });
      if (!r.error) break;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    if (r.error) throw r.error;
    return destino;
  } catch (e) {
    if (!semVolta) {
      if (copiados.length) await st.remove(copiados).catch(() => {});
      await sb.rpc("atd_juntar_cancelar", { p_destino: destino.id, p_outras: ids });
    }
    throw e;
  }
}

async function atdDescartar(g) {
  if (!confirm(`Descartar a gravação${g.cliente ? " de " + g.cliente : ""}? O áudio será apagado.`)) return;
  try {
    await atdApagarTudo(g.id);
    showToast("Gravação descartada.");
  } catch (e) {
    showToast("Não foi possível descartar: " + (e.message || e));
  }
  carregarMeusAtendimentos();
}

// ---------- análise (Fase 2) ----------
const atdNotaTxt = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const atdNotaClasse = (n) => (n == null ? "n-sem" : n >= 8 ? "n-boa" : n >= 6 ? "n-media" : "n-baixa");
const atdMedia = (arr) => (arr.length ? arr.reduce((s, n) => s + n, 0) / arr.length : null);
const ATD_OBJ_TXT = { bem_tratada: "Bem tratada", parcial: "Parcial", mal_tratada: "Mal tratada", nao_tratada: "Não tratada" };

async function atdReanalisar(g) {
  const { error } = await sb.rpc("atd_reanalisar", { p_id: g.id });
  if (error) { showToast("Não foi possível: " + error.message); return; }
  showToast("Ok! A gravação volta para a fila de análise.");
  carregarMeusAtendimentos();
}

function atdBarra(nota) {
  const pct = nota == null ? 0 : Math.max(0, Math.min(100, nota * 10));
  return el("div", { class: "atd-barra" }, [el("div", { class: "atd-barra-ench " + atdNotaClasse(nota), style: `width:${pct}%` })]);
}

// médias por critério de um conjunto de gravações prontas
function atdMediasCriterios(gravs) {
  const mapa = new Map();
  gravs.forEach((g) => (g.criterios || []).forEach((c) => {
    if (!c || !c.avaliado || c.nota == null) return;
    if (!mapa.has(c.chave)) mapa.set(c.chave, { chave: c.chave, nome: c.nome || c.chave, notas: [] });
    mapa.get(c.chave).notas.push(Number(c.nota));
  }));
  return [...mapa.values()].map((x) => ({ ...x, media: atdMedia(x.notas) }));
}

function atdPainelAnalises(base, ehGestao) {
  let prontas = base.filter((g) => g.status === "pronta" && Array.isArray(g.criterios));
  if (ehGestao && !atdDados.filtro) prontas = prontas.filter((g) => !/^Teste \(/.test(g.vendedor));
  if (!prontas.length) return null;
  const porData = (a, b) => new Date(a.criado_em) - new Date(b.criado_em);
  const caixa = el("div", { class: "atd-painel" });
  caixa.appendChild(el("div", { class: "atd-painel-cab" }, [
    el("h2", { class: "atd-h2" }, ehGestao ? (atdDados.filtro ? "Evolução de " + atdDados.filtro : "Padrões da equipe") : "Minha evolução"),
    el("span", { class: "atd-item-info" }, `${prontas.length} análise${prontas.length > 1 ? "s" : ""}`),
  ]));

  ["atendimento", "fechamento"].forEach((tipo) => {
    const doTipo = prontas.filter((g) => g.tipo === tipo).sort(porData);
    if (!doTipo.length) return;
    const comNota = doTipo.filter((g) => g.nota != null);
    const ok = doTipo.filter((g) => ATD_RES_OK.has(g.resultado)), nao = doTipo.filter((g) => !ATD_RES_OK.has(g.resultado));
    const sucessoTxt = tipo === "atendimento" ? ["pegou doc.", "não pegou"] : ["vendeu", "não fechou"];
    const bloco = el("div", { class: "atd-tipo-bloco" }, [
      el("div", { class: "atd-padrao-tit" }, `${ATD_TIPOS[tipo]} · ${doTipo.length} análise${doTipo.length > 1 ? "s" : ""} (${ok.length} ${sucessoTxt[0]}, ${nao.length} ${sucessoTxt[1]})`),
    ]);

    // nota geral (média) + tendência + gráfico
    const media = atdMedia(comNota.map((g) => Number(g.nota)));
    const tend = atdTendencia(comNota.map((g) => Number(g.nota)));
    bloco.appendChild(el("div", { class: "atd-tipo-topo" }, [
      el("div", { class: "atd-evol-nota" }, [
        el("div", { class: "atd-kpi-rot" }, "Nota geral (média)"),
        el("div", { class: "atd-evol-num " + atdNotaClasse(media) }, atdNotaTxt(media)),
        el("div", { class: "atd-evol-tend " + tend.classe }, tend.txt),
      ]),
      comNota.length >= 2 ? atdGrafico(comNota.slice(-20)) : el("div", { class: "atd-graf-vazio" }, "O gráfico de evolução aparece a partir da 2ª análise."),
    ]));

    // 3 pontos para melhorar (critérios mais fracos nas últimas 10 análises)
    const recentes = doTipo.slice(-10);
    const fracos = atdMediasCriterios(recentes).filter((c) => c.media < 8).sort((a, b) => a.media - b.media).slice(0, 3);
    const quadro = el("div", { class: "atd-melhorar-quadro" }, [el("div", { class: "atd-melhorar-tit" }, ehGestao && !atdDados.filtro ? "🎯 3 pontos que a equipe mais precisa melhorar" : "🎯 Os 3 pontos que você mais precisa melhorar")]);
    if (!fracos.length) quadro.appendChild(el("p", { class: "atd-item-info" }, "Nenhum ponto abaixo de 8 nas últimas análises. Continue assim! 👏"));
    fracos.forEach((c, i) => {
      // dica: comentário da IA na análise recente em que esse critério foi pior (a mais nova, no empate)
      let dica = "", piorNota = 99;
      for (let k = recentes.length - 1; k >= 0; k--) {
        const x = (recentes[k].criterios || []).find((y) => y.chave === c.chave && y.avaliado);
        if (x && x.comentario && Number(x.nota) < piorNota) { piorNota = Number(x.nota); dica = x.comentario; }
      }
      quadro.appendChild(el("div", { class: "atd-melhorar-item" }, [
        el("span", { class: "atd-melhorar-n" }, String(i + 1)),
        el("div", { class: "atd-melhorar-txt" }, [
          el("div", { class: "atd-melhorar-nome" }, [c.nome, el("span", { class: "atd-nota mini " + atdNotaClasse(c.media) }, atdNotaTxt(c.media))]),
          dica ? el("div", { class: "atd-an-coment" }, dica) : null,
        ]),
      ]));
    });
    bloco.appendChild(quadro);

    // todos os critérios (e, havendo os dois resultados, sucesso × insucesso)
    const geral = atdMediasCriterios(doTipo);
    if (geral.length) {
      const mOk = new Map(atdMediasCriterios(ok).map((x) => [x.chave, x.media]));
      const mNao = new Map(atdMediasCriterios(nao).map((x) => [x.chave, x.media]));
      const comparar = ok.length && nao.length;
      let destaque = null;
      if (comparar) {
        geral.forEach((c) => { c.dif = mOk.has(c.chave) && mNao.has(c.chave) ? mOk.get(c.chave) - mNao.get(c.chave) : null; });
        destaque = geral.filter((c) => c.dif != null).sort((a, b) => b.dif - a.dif)[0];
      }
      const det = el("details", { class: "atd-crit-det" }, [el("summary", {}, "Ver todas as etapas")]);
      geral.forEach((c) => {
        const tags = [];
        if (destaque && c === destaque && destaque.dif > 0.5) tags.push(el("span", { class: "atd-mini-tag pesa" }, "⚖️ mais pesa no resultado"));
        det.appendChild(el("div", { class: "atd-crit-linha" }, [
          el("div", { class: "atd-crit-nome" }, [c.nome, ...tags]),
          atdBarra(c.media),
          el("div", { class: "atd-crit-num" }, atdNotaTxt(c.media)),
          comparar ? el("div", { class: "atd-crit-comp", title: `Média quando ${sucessoTxt[0]} × quando ${sucessoTxt[1]}` },
            `${atdNotaTxt(mOk.get(c.chave))} × ${atdNotaTxt(mNao.get(c.chave))}`) : null,
        ]));
      });
      if (comparar) det.appendChild(el("div", { class: "atd-item-info" }, `À direita: média quando ${sucessoTxt[0]} × quando ${sucessoTxt[1]}. A maior diferença mostra o que mais separa sucesso de insucesso.`));
      if (ehGestao && comparar) det.open = true;
      bloco.appendChild(det);
    }
    caixa.appendChild(bloco);
  });

  // gestão sem filtro: média por vendedor
  if (ehGestao && !atdDados.filtro) {
    const porV = new Map();
    prontas.filter((g) => g.nota != null).forEach((g) => { if (!porV.has(g.vendedor)) porV.set(g.vendedor, []); porV.get(g.vendedor).push(Number(g.nota)); });
    if (porV.size > 1) {
      const linhas = [...porV.entries()].map(([v, ns]) => ({ v, m: atdMedia(ns), n: ns.length })).sort((a, b) => b.m - a.m);
      caixa.appendChild(el("div", { class: "atd-tipo-bloco" }, [
        el("div", { class: "atd-padrao-tit" }, "Nota média por vendedor"),
        ...linhas.map((x) => el("div", { class: "atd-crit-linha" }, [
          el("div", { class: "atd-crit-nome" }, `${x.v} (${x.n})`), atdBarra(x.m), el("div", { class: "atd-crit-num" }, atdNotaTxt(x.m)),
        ])),
      ]));
    }
  }
  return caixa;
}

// evoluindo / regredindo: média das últimas (até 5) × as anteriores (até 5)
function atdTendencia(notas) {
  if (notas.length < 2) return { txt: notas.length ? "Ainda poucas análises para ver a tendência" : "", classe: "" };
  const n = Math.min(5, Math.floor(notas.length / 2));
  const dif = atdMedia(notas.slice(-n)) - atdMedia(notas.slice(-2 * n, -n));
  if (dif >= 0.3) return { txt: `▲ Evoluindo (+${atdNotaTxt(dif)})`, classe: "sobe" };
  if (dif <= -0.3) return { txt: `▼ Regredindo (−${atdNotaTxt(-dif)})`, classe: "desce" };
  return { txt: "● Estável", classe: "estavel" };
}

// gráfico de linha das notas (0 a 10), da mais antiga para a mais recente
function atdGrafico(gravs) {
  const W = 320, H = 130, L = 26, R = 10, T = 10, B = 22;
  const x = (i) => L + (gravs.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (gravs.length - 1));
  const y = (n) => T + (1 - n / 10) * (H - T - B);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "atd-graf");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Evolução das notas: " + gravs.map((g) => atdNotaTxt(g.nota)).join(", "));
  const add = (tag, attrs, txt) => { const e = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); if (txt != null) e.textContent = txt; svg.appendChild(e); return e; };
  [0, 5, 10].forEach((v) => {
    add("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "atd-graf-grade" });
    add("text", { x: L - 6, y: y(v) + 3.5, class: "atd-graf-rot", "text-anchor": "end" }, String(v));
  });
  const pts = gravs.map((g, i) => [x(i), y(Number(g.nota))]);
  add("polyline", { points: pts.map((p) => p.join(",")).join(" "), class: "atd-graf-linha" });
  gravs.forEach((g, i) => {
    const c = add("circle", { cx: pts[i][0], cy: pts[i][1], r: 4.5, class: "atd-graf-ponto " + atdNotaClasse(Number(g.nota)) });
    const d = new Date(g.criado_em).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    const t = document.createElementNS(ns, "title");
    t.textContent = `${d} · ${g.cliente || ""} · nota ${atdNotaTxt(g.nota)} · ${ATD_RES_TXT[g.resultado] || ""}`;
    c.appendChild(t);
  });
  const d0 = new Date(gravs[0].criado_em).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const d1 = new Date(gravs[gravs.length - 1].criado_em).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  add("text", { x: L, y: H - 6, class: "atd-graf-rot" }, d0);
  add("text", { x: W - R, y: H - 6, class: "atd-graf-rot", "text-anchor": "end" }, d1);
  return el("div", { class: "atd-graf-caixa" }, [svg]);
}

// detalhe da análise
async function atdVerAnalise(g) {
  const { data, error } = await sb.from("atendimentos_gravacoes").select("analise, transcricao, nota, analisado_em").eq("id", g.id).single();
  if (error || !data || !data.analise) { showToast("Não foi possível abrir a análise" + (error ? ": " + error.message : ".")); return; }
  const a = data.analise;
  const ok = ATD_RES_OK.has(g.resultado);
  const sec = (titulo, filhos) => {
    const f = (filhos || []).filter(Boolean);
    return f.length ? el("section", { class: "atd-sec" }, [el("h3", {}, titulo), ...f]) : null;
  };
  const trecho = (x) => (x && x.trecho ? el("div", { class: "atd-trecho" }, [x.tempos && x.tempos.length ? el("span", { class: "atd-trecho-t" }, atdDuracao(x.tempos[0])) : null, "“" + x.trecho + "”"]) : null);

  const corpo = el("div", { class: "atd-analise" }, [
    el("div", { class: "atd-an-topo" }, [
      el("div", { class: "atd-an-nota " + atdNotaClasse(data.nota) }, [el("small", {}, "Nota"), el("strong", {}, atdNotaTxt(data.nota))]),
      el("div", { class: "atd-an-resumo" }, [
        el("div", { class: "atd-item-tags" }, [
          g.tipo ? el("span", { class: "atd-tag t-" + g.tipo }, ATD_TIPOS[g.tipo]) : null,
          g.resultado ? el("span", { class: "atd-tag " + (ok ? "r-ok" : "r-nao") }, (ok ? "✓ " : "✕ ") + ATD_RES_TXT[g.resultado]) : null,
          a.fala_vendedor_pct ? el("span", { class: "atd-item-info" }, `🗣️ vendedor falou ~${a.fala_vendedor_pct}% do tempo`) : null,
        ]),
        el("p", {}, a.resumo || ""),
      ]),
    ]),
    a.acao_pratica ? el("div", { class: "atd-acao-pratica" }, [el("strong", {}, "🎯 Para treinar no próximo: "), a.acao_pratica]) : null,
    a.momento_decisivo && a.momento_decisivo.descricao ? sec(ok ? "✨ O que fez dar certo" : "📍 Onde se perdeu", [el("p", {}, a.momento_decisivo.descricao), trecho(a.momento_decisivo)]) : null,
    sec("Notas por etapa", (a.criterios || []).map((c) => el("div", { class: "atd-an-crit" + (c.avaliado ? "" : " nao-aval") }, [
      el("div", { class: "atd-crit-linha" }, [el("div", { class: "atd-crit-nome" }, c.nome), atdBarra(c.avaliado ? c.nota : null), el("div", { class: "atd-crit-num" }, c.avaliado ? String(c.nota) : "n/a")]),
      el("div", { class: "atd-an-coment" }, c.comentario || ""),
      c.avaliado ? trecho(c) : null,
    ]))),
    sec("👍 O que você fez bem", (a.fez_bem || []).map((x) => el("div", { class: "atd-ponto bom" }, [el("strong", {}, x.titulo), el("p", {}, x.detalhe), trecho(x)]))),
    sec("🔧 O que pode melhorar", (a.melhorar || []).map((x) => el("div", { class: "atd-ponto melhorar" }, [
      el("strong", {}, x.titulo), el("p", {}, x.detalhe), trecho(x),
      x.como_falar ? el("div", { class: "atd-como-falar" }, [el("small", {}, "💬 Como poderia falar"), "“" + x.como_falar + "”"]) : null,
    ]))),
    sec("🛡️ Objeções", (a.objecoes || []).map((x) => el("div", { class: "atd-ponto" }, [
      el("div", { class: "atd-obj-cab" }, [el("strong", {}, x.objecao), el("span", { class: "atd-mini-tag obj-" + x.avaliacao }, ATD_OBJ_TXT[x.avaliacao] || x.avaliacao)]),
      el("p", {}, x.como_tratou), trecho(x),
      x.sugestao ? el("div", { class: "atd-como-falar" }, [el("small", {}, "💬 Resposta sugerida"), "“" + x.sugestao + "”"]) : null,
    ]))),
    sec("🧲 Gatilhos mentais", [
      (a.gatilhos_usados || []).length ? el("div", { class: "atd-chips" }, [el("small", {}, "Usou:"), ...a.gatilhos_usados.map((x) => el("span", { class: "atd-chip ok", title: x.trecho || "" }, x.gatilho))]) : null,
      (a.gatilhos_faltaram || []).length ? el("div", { class: "atd-chips" }, [el("small", {}, "Faltou:"), ...a.gatilhos_faltaram.map((x) => el("span", { class: "atd-chip falta" }, x))]) : null,
    ]),
    sec("💡 Argumentos que fariam diferença", (a.argumentos_faltaram || []).length ? [el("ul", {}, a.argumentos_faltaram.map((x) => el("li", {}, x)))] : []),
    sec("👀 Sinais do cliente", (a.sinais_cliente || []).map((x) => el("div", { class: "atd-ponto " + (x.tipo === "interesse" ? "bom" : "melhorar") }, [
      el("strong", {}, x.tipo === "interesse" ? "Interesse" : "Desconfiança"), el("p", {}, x.descricao), trecho(x),
    ]))),
    a.proximo_passo ? sec(g.tipo === "fechamento" && ok ? "🤝 Pós-venda" : "📞 Próximo passo / follow-up", [el("p", {}, a.proximo_passo)]) : null,
    (data.transcricao || []).length ? el("details", { class: "atd-transc" }, [
      el("summary", {}, `Transcrição (${data.transcricao.length} trechos)`),
      el("div", { class: "atd-transc-box" }, data.transcricao.map((t) => el("div", { class: "atd-transc-linha" }, [el("span", { class: "atd-trecho-t" }, atdDuracao(t.s)), t.t]))),
    ]) : null,
    el("p", { class: "atd-item-info" }, "Análise feita por IA a partir da transcrição — ela pode confundir quem disse o quê. Use como apoio de treino."),
  ]);
  atdModal(`Análise · ${g.cliente || "atendimento"}`, `${g.vendedor} · ${atdDataHora(g.criado_em)}${g.duracao_seg ? " · " + atdDuracao(g.duracao_seg) : ""}`, [corpo]);
  const box = document.body.lastElementChild && document.body.lastElementChild.querySelector(".modal-box");
  if (box) box.classList.add("atd-modal-grande");
}
