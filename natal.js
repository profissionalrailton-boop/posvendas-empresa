// Desfile de Natal (dezembro): de tempos em tempos algo atravessa a tela dos painéis: trenó do Papai Noel
// puxando a faixa da meta, neve caindo, presente deslizando pelo rodapé, estrela cadente.
// Mesmo funcionamento do halloween.js/viagem.js: só com painel do tema visível, nunca atrapalha cliques
// (pointer-events: none) e não roda para quem pediu menos movimento no sistema operacional.
(function () {
  const INTERVALO_MIN_MS = 15000;
  const INTERVALO_MAX_MS = 30000;
  const menosMovimento = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (menosMovimento) return;
  if (!document.querySelector(".sx-painel.tema-natal")) return; // fora do Natal (ver TEMAS_DO_MES em metas.js)

  const conteudo = document.getElementById("sx-conteudo");
  if (!conteudo) return;
  const palco = document.createElement("div");
  palco.className = "hw-palco";
  palco.setAttribute("aria-hidden", "true");
  conteudo.appendChild(palco);

  const FRASES = ["Feliz Natal, Infinity! 🎄", "Bora bater os 2 milhões! 🎁", "Meta de Natal: R$ 2 milhões em Adesão! 🎅", "200 mil cada: esse é o presente! ⭐", "Ho ho ho! Fecha mais uma! 🔔"];

  function painelComTemaVisivel() {
    return [...document.querySelectorAll(".sx-painel.tema-natal")].some((p) => !p.classList.contains("hidden"));
  }
  function criar(conteudoHtml, classe) {
    const n = document.createElement("div");
    n.className = "hw-bicho " + (classe || "");
    n.innerHTML = conteudoHtml;
    palco.appendChild(n);
    return n;
  }
  const aleatorio = (a, b) => a + Math.random() * (b - a);
  const espelho = (txt, tam) => `<span class="hw-emoji" style="font-size:${tam}px;display:inline-block;transform:scaleX(-1)">${txt}</span>`;
  const normal = (txt, tam) => `<span class="hw-emoji" style="font-size:${tam}px">${txt}</span>`;

  // trenó do Papai Noel com as renas na frente, puxando a faixa; sobe e desce de leve
  function treno() {
    const L = palco.clientWidth, H = palco.clientHeight;
    const daEsquerda = Math.random() < 0.5;
    const frase = FRASES[Math.floor(Math.random() * FRASES.length)];
    // 🦌 e 🛷 olham para a esquerda: indo para a direita, espelha os dois
    const a = criar(daEsquerda
      ? `<span class="nt-faixa">${frase}</span>${espelho("🛷", 30)}${normal("🎅", 28)}${espelho("🦌", 28)}${espelho("🦌", 28)}`
      : `${normal("🦌", 28)}${normal("🦌", 28)}${normal("🎅", 28)}${normal("🛷", 30)}<span class="nt-faixa">${frase}</span>`,
    "nt-treno");
    const largura = 400;
    const x0 = daEsquerda ? -largura - 20 : L + 20, x1 = daEsquerda ? L + 40 : -largura - 40;
    const y = aleatorio(30, Math.max(50, H * 0.32));
    const quadros = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      quadros.push({ transform: `translate(${x0 + (x1 - x0) * t}px, ${y + Math.sin(t * Math.PI * 2) * 16}px)` });
    }
    a.animate(quadros, { duration: aleatorio(10000, 12000), easing: "linear", fill: "both" }).onfinish = () => a.remove();
  }

  // neve: flocos caindo e balançando
  function neve() {
    const L = palco.clientWidth, H = palco.clientHeight;
    for (let i = 0; i < 14; i++) {
      const f = criar("❄️", "hw-emoji");
      f.style.fontSize = `${aleatorio(12, 24)}px`;
      const x = aleatorio(0, L - 20);
      const vai = aleatorio(-40, 40);
      f.animate([
        { transform: `translate(${x}px, -30px) rotate(0deg)`, opacity: 0 },
        { opacity: 0.85, offset: 0.1 },
        { transform: `translate(${x + vai}px, ${H * 0.5}px) rotate(180deg)`, opacity: 0.85, offset: 0.5 },
        { transform: `translate(${x - vai}px, ${H + 10}px) rotate(360deg)`, opacity: 0 },
      ], { duration: aleatorio(7000, 10000), delay: aleatorio(0, 3500), easing: "linear", fill: "both" }).onfinish = () => f.remove();
    }
  }

  // presente pulando pelo rodapé
  function presente() {
    const L = palco.clientWidth, H = palco.clientHeight;
    const p = criar("🎁", "hw-emoji");
    const tam = aleatorio(30, 38);
    p.style.fontSize = `${tam}px`;
    const daEsquerda = Math.random() < 0.5;
    const x0 = daEsquerda ? -60 : L + 20, x1 = daEsquerda ? L + 60 : -80;
    const chao = H - tam - 18;
    const quadros = [];
    for (let k = 0; k <= 24; k++) {
      const t = k / 24;
      quadros.push({ transform: `translate(${x0 + (x1 - x0) * t}px, ${chao - Math.abs(Math.sin(t * Math.PI * 4)) * 22}px) rotate(${Math.sin(t * Math.PI * 8) * 8}deg)` });
    }
    p.animate(quadros, { duration: aleatorio(7000, 9000), easing: "linear", fill: "both" }).onfinish = () => p.remove();
  }

  // estrela cadente cruzando o alto da tela
  function estrela() {
    const L = palco.clientWidth, H = palco.clientHeight;
    const s = criar("🌟", "hw-emoji");
    s.style.fontSize = "26px";
    const y0 = aleatorio(10, H * 0.15), y1 = y0 + aleatorio(80, 160);
    s.animate([
      { transform: `translate(${L + 20}px, ${y0}px) scale(0.6)`, opacity: 0 },
      { opacity: 1, offset: 0.2 },
      { transform: `translate(${L * 0.4}px, ${(y0 + y1) / 2}px) scale(1)`, opacity: 1, offset: 0.6 },
      { transform: `translate(-60px, ${y1}px) scale(0.6)`, opacity: 0 },
    ], { duration: 3500, easing: "ease-in", fill: "both" }).onfinish = () => s.remove();
  }

  const DESFILE = [treno, neve, presente, estrela];
  let ultimo = -1;
  function proximo() {
    setTimeout(() => {
      if (!document.hidden && painelComTemaVisivel() && palco.childElementCount === 0) {
        let i;
        do { i = Math.floor(Math.random() * DESFILE.length); } while (i === ultimo && DESFILE.length > 1);
        ultimo = i;
        try { DESFILE[i](); } catch (e) { /* enfeite: nunca pode quebrar o painel */ }
      }
      proximo();
    }, aleatorio(INTERVALO_MIN_MS, INTERVALO_MAX_MS));
  }
  // o primeiro (trenó com a faixa) aparece logo depois de abrir, para mostrar que existe
  setTimeout(() => { if (painelComTemaVisivel()) { ultimo = 0; try { treno(); } catch (e) { /* ignora */ } } proximo(); }, 4000);
})();
