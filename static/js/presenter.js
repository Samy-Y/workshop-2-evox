(function () {
  "use strict";

  var EVOX = window.EVOX;
  var esc = EVOX.esc;

  var PIN_STORAGE_KEY = "evox_presenter_pin";
  var state = null;
  var lastMainSig = "";
  var lastSidebarSig = "";
  var pollBusy = false;
  var modalMembersList = [];
  var dataEditorOpen =
    window.location.pathname.replace(/\/+$/, "").endsWith("/data") ||
    window.location.search.indexOf("tab=data") !== -1;
  var dataEditorTab = "general";
  var editorData = null;

  var els = {};

  function getSavedPin() {
    return sessionStorage.getItem(PIN_STORAGE_KEY) || "";
  }

  function savePin(pin) {
    sessionStorage.setItem(PIN_STORAGE_KEY, pin);
  }

  function clearPin() {
    sessionStorage.removeItem(PIN_STORAGE_KEY);
  }

  async function presApi(endpoint, bodyObj, method) {
    return EVOX.api(endpoint, {
      method: method || "POST",
      headers: { "X-Presenter-Pin": getSavedPin() },
      body: bodyObj,
    });
  }

  function showAuthScreen(show) {
    els.authWrap.classList.toggle("hidden", !show);
    els.appWrap.classList.toggle("hidden", show);
  }

  function refreshTimerUI() {
    if (!els.timerDisplay) return;
    var rem = EVOX.Timer.getRemaining();
    els.timerDisplay.textContent = EVOX.Timer.formatMMSS(rem);
    els.timerDisplay.classList.toggle("is-urgent", EVOX.Timer.running && rem > 0 && rem <= 10);
    if (els.btnTimerStart && els.btnTimerPause) {
      els.btnTimerStart.disabled = EVOX.Timer.running;
      els.btnTimerPause.disabled = !EVOX.Timer.running;
    }
  }

  function updateTopBar() {
    if (!state) return;
    els.phaseNav.querySelectorAll("[data-phase]").forEach(function (btn) {
      btn.classList.toggle(
        "is-active",
        !dataEditorOpen && btn.getAttribute("data-phase") === state.phase
      );
    });
    if (els.btnToggleData) {
      els.btnToggleData.classList.toggle("is-active", dataEditorOpen);
    }
    if (els.presGrid) {
      els.presGrid.classList.toggle("is-data-mode", dataEditorOpen);
    }
    refreshTimerUI();
  }

  // ------------------------------------------------------------------
  // Modals (Isolated from polling DOM updates)
  // ------------------------------------------------------------------
  function closeModal() {
    els.modalRoot.innerHTML = "";
    els.modalRoot.classList.add("hidden");
  }

  function renderModalMemberPills() {
    var wrap = document.getElementById("m-member-pills");
    if (!wrap) return;
    if (!modalMembersList.length) {
      wrap.innerHTML = '<span style="font-size:0.82rem; color:var(--ink-muted);">Aucun joueur</span>';
      return;
    }
    wrap.innerHTML = modalMembersList
      .map(function (m, idx) {
        return (
          '<span class="member-pill">' +
          "<span>" +
          esc(m) +
          "</span>" +
          '<button type="button" class="member-pill-rm" data-m-rm="' +
          idx +
          '">×</button>' +
          "</span>"
        );
      })
      .join("");
    wrap.querySelectorAll("[data-m-rm]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        modalMembersList.splice(parseInt(btn.getAttribute("data-m-rm"), 10), 1);
        renderModalMemberPills();
      });
    });
  }

  function addModalMember() {
    var inp = document.getElementById("m-member-single");
    if (!inp) return;
    var val = inp.value.replace(/\s+/g, " ").trim().slice(0, 45);
    if (!val) return;
    if (modalMembersList.length >= 8) {
      EVOX.toast("Maximum 8 joueurs par équipe.", true);
      return;
    }
    modalMembersList.push(val);
    inp.value = "";
    renderModalMemberPills();
    inp.focus();
  }

  function openTeamEditModal(team) {
    modalMembersList = Array.isArray(team.members_list) ? team.members_list.slice() : [];
    els.modalRoot.classList.remove("hidden");
    els.modalRoot.innerHTML =
      '<div class="nb-modal-backdrop" id="modal-bg">' +
      '<div class="nb-card nb-modal">' +
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
      "<h3>Modifier " +
      esc(team.slot_label) +
      "</h3>" +
      '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" id="modal-close">Fermer</button>' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="m-team-name">Nom de l\'équipe</label>' +
      '<input id="m-team-name" class="nb-input" type="text" maxlength="50" value="' +
      esc(team.name || "") +
      '">' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="m-member-single">Joueurs (un par un)</label>' +
      '<div class="member-adder-row">' +
      '<input id="m-member-single" class="nb-input" type="text" maxlength="45" placeholder="Ex : Nour Eddine">' +
      '<button type="button" id="m-add-member" class="nb-btn nb-btn-sm nb-btn-dark">+ Ajouter</button>' +
      "</div>" +
      '<div id="m-member-pills" class="member-pills-wrap" style="margin-top:8px;"></div>' +
      "</div>" +
      '<div style="display:flex; justify-content:flex-end; gap:10px;">' +
      '<button type="button" class="nb-btn nb-btn-blue" id="modal-save-team">Enregistrer</button>' +
      "</div>" +
      "</div>" +
      "</div>";

    renderModalMemberPills();

    document.getElementById("modal-close").addEventListener("click", closeModal);
    document.getElementById("m-add-member").addEventListener("click", addModalMember);
    document.getElementById("m-member-single").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        addModalMember();
      }
    });

    document.getElementById("modal-save-team").addEventListener("click", async function () {
      addModalMember();
      var name = document.getElementById("m-team-name").value.trim();
      try {
        await presApi("api/presenter/team", {
          action: "update",
          team_id: team.id,
          name: name,
          members_list: modalMembersList,
        });
        closeModal();
        EVOX.toast("Équipe mise à jour.");
        await pollState(true);
      } catch (err) {
        EVOX.toast(err.message, true);
      }
    });
  }

  function openPostEditModal(opts) {
    els.modalRoot.classList.remove("hidden");
    els.modalRoot.innerHTML =
      '<div class="nb-modal-backdrop">' +
      '<div class="nb-card nb-modal">' +
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
      "<h3>" +
      esc(opts.heading) +
      "</h3>" +
      '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" id="modal-close">Fermer</button>' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="m-post-title">Titre</label>' +
      '<input id="m-post-title" class="nb-input" type="text" maxlength="180" value="' +
      esc(opts.title || "") +
      '">' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="m-post-body">Texte (3–4 lignes)</label>' +
      '<textarea id="m-post-body" class="nb-textarea" rows="5" maxlength="800">' +
      esc(opts.body || "") +
      "</textarea>" +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="m-post-source">Source</label>' +
      '<input id="m-post-source" class="nb-input" type="text" maxlength="180" value="' +
      esc(opts.source || "") +
      '">' +
      "</div>" +
      '<div style="display:flex; justify-content:flex-end; gap:10px;">' +
      '<button type="button" class="nb-btn nb-btn-blue" id="modal-save-post">Sauvegarder</button>' +
      "</div>" +
      "</div>" +
      "</div>";

    document.getElementById("modal-close").addEventListener("click", closeModal);
    document.getElementById("modal-save-post").addEventListener("click", async function () {
      var title = document.getElementById("m-post-title").value.trim();
      var body = document.getElementById("m-post-body").value.trim();
      var source = document.getElementById("m-post-source").value.trim();
      if (!title || !body || !source) {
        EVOX.toast("Titre, texte et source sont obligatoires.", true);
        return;
      }
      try {
        await opts.onSave({ title: title, body: body, source: source });
        closeModal();
        EVOX.toast("Post sauvegardé.");
        await pollState(true);
      } catch (err) {
        EVOX.toast(err.message, true);
      }
    });
  }

  function openResetConfirmModal() {
    els.modalRoot.classList.remove("hidden");
    els.modalRoot.innerHTML =
      '<div class="nb-modal-backdrop">' +
      '<div class="nb-card nb-modal">' +
      '<span class="nb-badge nb-badge-red" style="align-self:flex-start;">Attention · Action irréversible</span>' +
      "<h3>Réinitialiser toute la session ?</h3>" +
      "<p>Toutes les inscriptions d'équipes, soumissions Red Team, votes Blue Team et scores seront remis à zéro (retour au LOBBY).</p>" +
      '<div style="display:flex; justify-content:flex-end; gap:10px; margin-top:6px;">' +
      '<button type="button" class="nb-btn nb-btn-subtle" id="modal-cancel-reset">Annuler</button>' +
      '<button type="button" class="nb-btn nb-btn-red" id="modal-confirm-reset">Oui, tout réinitialiser</button>' +
      "</div>" +
      "</div>" +
      "</div>";

    document.getElementById("modal-cancel-reset").addEventListener("click", closeModal);
    document.getElementById("modal-confirm-reset").addEventListener("click", async function () {
      try {
        await presApi("api/presenter/test", { action: "reset_session" });
        closeModal();
        EVOX.toast("Session réinitialisée à neuf !");
        await pollState(true);
      } catch (err) {
        EVOX.toast(err.message, true);
      }
    });
  }

  // ------------------------------------------------------------------
  // Phase Panels (Always structured as fixed header + .pres-panel-scroll)
  // ------------------------------------------------------------------
  function renderLobbyPanel() {
    var teams = state.teams || [];
    var joinedCount = teams.filter(function (t) {
      return t.joined;
    }).length;

    var cardsHtml = teams
      .map(function (t) {
        return (
          '<div class="nb-card-sm pres-team-card">' +
          '<div style="display:flex; justify-content:space-between; align-items:center;">' +
          '<span class="nb-badge ' +
          (t.joined ? "nb-badge-blue" : "nb-badge-subtle") +
          '">' +
          esc(t.slot_label) +
          "</span>" +
          '<span style="font-size:0.78rem; font-weight:700;">' +
          (t.joined ? "Inscrite ✓" : "Vide") +
          "</span>" +
          "</div>" +
          '<div style="font-family:var(--font-display); font-weight:700; font-size:1.05rem;">' +
          esc(t.joined ? t.display_name : "En attente…") +
          "</div>" +
          '<div style="font-size:0.84rem; color:var(--ink-muted); min-height:20px;">' +
          esc(t.members || "Aucun joueur saisi") +
          "</div>" +
          '<div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:2px;">' +
          '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" data-edit-team="' +
          t.id +
          '">Éditer</button>' +
          (t.has_device_lock
            ? '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" data-unlock-team="' +
              t.id +
              '">Libérer appareil</button>'
            : "") +
          (t.joined
            ? '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" data-clear-team="' +
              t.id +
              '">Vider</button>'
            : "") +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-dark">Phase 1 · Lobby</span>' +
      '<h2 style="margin-top:4px;">Inscription des équipes (' +
      joinedCount +
      " / 4)</h2>" +
      "</div>" +
      '<div style="display:flex; gap:8px;">' +
      '<button type="button" id="cta-to-transition-ib" class="nb-btn nb-btn-sm nb-btn-yellow">Écran de transition →</button>' +
      '<button type="button" id="cta-to-icebreaker" class="nb-btn nb-btn-sm nb-btn-blue">Lancer Brise-glace (#1) →</button>' +
      "</div>" +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div class="pres-teams-grid">' +
      cardsHtml +
      "</div>" +
      "</div>";

    document.getElementById("cta-to-transition-ib").addEventListener("click", function () {
      changePhase("TRANSITION", { transition_to: "ICEBREAKER" });
    });
    document.getElementById("cta-to-icebreaker").addEventListener("click", function () {
      changePhase("ICEBREAKER");
    });

    els.mainPanel.querySelectorAll("[data-edit-team]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var tid = parseInt(btn.getAttribute("data-edit-team"), 10);
        var team = teams.find(function (x) {
          return x.id === tid;
        });
        if (team) openTeamEditModal(team);
      });
    });

    els.mainPanel.querySelectorAll("[data-unlock-team]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var tid = parseInt(btn.getAttribute("data-unlock-team"), 10);
        await presApi("api/presenter/team", { action: "release_device", team_id: tid });
        EVOX.toast("Appareil libéré pour l'Équipe " + tid + ".");
        await pollState(true);
      });
    });

    els.mainPanel.querySelectorAll("[data-clear-team]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var tid = parseInt(btn.getAttribute("data-clear-team"), 10);
        await presApi("api/presenter/team", { action: "clear", team_id: tid });
        EVOX.toast("Créneau Équipe " + tid + " vidé.");
        await pollState(true);
      });
    });
  }

  function renderTransitionPanel() {
    var tr = state.transition || { to: "ICEBREAKER", to_label: "Brise-glace", label: "" };
    var nextOptions = [
      { id: "ICEBREAKER", label: "2. Brise-glace (#1–#3)" },
      { id: "RED_TEAM", label: "3. Phase Red Team (30 min)" },
      { id: "BLUE_TEAM", label: "4. Phase Blue Team" },
      { id: "GRAND_REVEAL", label: "5. Grand Reveal & Podium" },
      { id: "LOBBY", label: "1. Lobby" },
    ];
    var optHtml = nextOptions
      .map(function (o) {
        return (
          '<option value="' +
          o.id +
          '" ' +
          (tr.to === o.id ? "selected" : "") +
          ">" +
          esc(o.label) +
          "</option>"
        );
      })
      .join("");

    var presets = [
      "Présentation en cours — Suivez l'écran principal",
      "Présentation des outils — La phase Red Team arrive bientôt",
      "Fin de la rédaction Red Team — Place aux débats Blue Team !",
      "Délibération finale — Le Grand Reveal commence dans un instant !",
    ];
    var presetBtns = presets
      .map(function (txt, idx) {
        return (
          '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" data-tr-preset="' +
          idx +
          '">' +
          esc(txt) +
          "</button>"
        );
      })
      .join("");

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-yellow">Pause · Écran de transition actif</span>' +
      '<h2 style="margin-top:4px;">En attente avant : ' +
      esc(tr.to_label) +
      "</h2>" +
      "</div>" +
      '<button type="button" id="btn-tr-launch" class="nb-btn nb-btn-blue">Lancer : ' +
      esc(tr.to_label) +
      " →</button>" +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div class="nb-card-sm" style="padding:14px; background:var(--yellow-soft);">' +
      '<p style="font-size:0.9rem;"><strong>Affichage actuel sur /stage et mobiles :</strong> « ' +
      esc(tr.label) +
      " »</p>" +
      "</div>" +
      '<div class="nb-card-sm" style="padding:14px; display:flex; flex-direction:column; gap:10px;">' +
      "<div>" +
      '<label class="nb-label" for="sel-tr-next">Prochaine phase cible</label>' +
      '<select id="sel-tr-next" class="nb-select">' +
      optHtml +
      "</select>" +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="inp-tr-msg">Message affiché sur l\'écran d\'attente</label>' +
      '<div style="display:flex; gap:8px;">' +
      '<input id="inp-tr-msg" class="nb-input" type="text" maxlength="160" value="' +
      esc(tr.label) +
      '">' +
      '<button type="button" id="btn-tr-save-msg" class="nb-btn nb-btn-sm nb-btn-dark">Appliquer</button>' +
      "</div>" +
      "</div>" +
      "<div>" +
      '<span class="nb-label">Messages rapides</span>' +
      '<div style="display:flex; flex-direction:column; gap:6px;">' +
      presetBtns +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>";

    document.getElementById("btn-tr-launch").addEventListener("click", function () {
      changePhase(tr.to || "ICEBREAKER");
    });

    document.getElementById("sel-tr-next").addEventListener("change", async function (e) {
      await presApi("api/presenter/transition", { transition_to: e.target.value });
      await pollState(true);
    });

    document.getElementById("btn-tr-save-msg").addEventListener("click", async function () {
      var val = document.getElementById("inp-tr-msg").value.trim();
      await presApi("api/presenter/transition", { transition_label: val });
      EVOX.toast("Message de transition mis à jour.");
      await pollState(true);
    });

    els.mainPanel.querySelectorAll("[data-tr-preset]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        var i = parseInt(btn.getAttribute("data-tr-preset"), 10);
        await presApi("api/presenter/transition", { transition_label: presets[i] });
        await pollState(true);
      });
    });
  }

  function renderIcebreakerPanel() {
    var ib = state.icebreaker || { index: 0, questions: [] };
    var q = ib.questions[ib.index] || { code: "#1", statement: "", verdict: "faux", explanation: "", votes: {} };
    var votesMap = q.votes || {};

    var vraiCount = 0;
    var fauxCount = 0;
    Object.keys(votesMap).forEach(function (k) {
      if (votesMap[k] === "vrai") vraiCount++;
      else if (votesMap[k] === "faux") fauxCount++;
    });

    var qBtns = ib.questions
      .map(function (item) {
        return (
          '<button type="button" class="nb-btn nb-btn-sm ' +
          (item.idx === ib.index ? "nb-btn-dark" : "nb-btn-subtle") +
          '" data-ib-idx="' +
          item.idx +
          '">Affirmation ' +
          esc(item.code) +
          "</button>"
        );
      })
      .join("");

    var teamRows = (state.teams || [])
      .map(function (t) {
        var v = votesMap[String(t.id)];
        var badge = '<span class="nb-badge nb-badge-subtle">En attente…</span>';
        if (v === "vrai") badge = '<span class="nb-badge nb-badge-blue">VRAI</span>';
        else if (v === "faux") badge = '<span class="nb-badge nb-badge-red">FAUX</span>';
        return (
          "<tr>" +
          "<td><strong>" +
          esc(t.display_name) +
          "</strong></td>" +
          "<td>" +
          badge +
          "</td>" +
          "</tr>"
        );
      })
      .join("");

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-blue">Phase 2 · Brise-glace</span>' +
      '<h2 style="margin-top:4px;">Votes d\'échauffement #1–#3</h2>' +
      "</div>" +
      '<div style="display:flex; gap:8px;">' +
      '<button type="button" id="cta-to-transition-red" class="nb-btn nb-btn-sm nb-btn-yellow">Transition vers Red Team →</button>' +
      '<button type="button" id="cta-to-red" class="nb-btn nb-btn-sm nb-btn-red">Lancer Red Team →</button>' +
      "</div>" +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div style="padding:10px 12px; border:1.5px dashed #000; border-radius:4px; background:var(--blue-soft); font-size:0.84rem;">' +
      "<strong>Mode discret sur /stage :</strong> l'écran principal affiche uniquement l'affirmation en cours et ne projette jamais les votes des équipes." +
      "</div>" +
      '<div style="display:flex; flex-wrap:wrap; gap:8px;">' +
      qBtns +
      "</div>" +
      '<div class="nb-card-sm" style="padding:14px; background:var(--bg-paper); display:flex; flex-direction:column; gap:8px;">' +
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
      '<span class="nb-badge nb-badge-dark">Mémo Animateur · Affirmation ' +
      esc(q.code) +
      "</span>" +
      '<span class="nb-badge ' +
      (q.verdict === "vrai" ? "nb-badge-blue" : "nb-badge-red") +
      '">Verdict : ' +
      q.verdict.toUpperCase() +
      "</span>" +
      "</div>" +
      '<p style="font-weight:600; font-size:0.95rem;">' +
      esc(q.statement) +
      "</p>" +
      '<p style="font-size:0.85rem; color:var(--ink-muted);">Explication : ' +
      esc(q.explanation) +
      "</p>" +
      "</div>" +
      '<div style="font-family:var(--font-display); font-weight:700; font-size:0.92rem;">Suivi privé (non projeté) : <span style="color:var(--blue);">' +
      vraiCount +
      ' VRAI</span> · <span style="color:var(--red);">' +
      fauxCount +
      " FAUX</span></div>" +
      '<table class="pres-votes-table"><thead><tr><th>Équipe</th><th>Vote (privé régie)</th></tr></thead><tbody>' +
      teamRows +
      "</tbody></table>" +
      "</div>";

    document.getElementById("cta-to-transition-red").addEventListener("click", function () {
      changePhase("TRANSITION", { transition_to: "RED_TEAM" });
    });
    document.getElementById("cta-to-red").addEventListener("click", function () {
      changePhase("RED_TEAM");
    });

    els.mainPanel.querySelectorAll("[data-ib-idx]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        await presApi("api/presenter/icebreaker", {
          index: parseInt(btn.getAttribute("data-ib-idx"), 10),
        });
        await pollState(true);
      });
    });
  }

  function renderRedTeamPanel() {
    var rt = state.red_team || { submitted_count: 0, total_expected: 8, cards: [] };
    var teamsById = {};
    (state.teams || []).forEach(function (t) {
      teamsById[t.id] = t;
    });

    var cardsHtml = (rt.cards || [])
      .map(function (c) {
        var tName = teamsById[c.team_id] ? teamsById[c.team_id].display_name : "Équipe " + c.team_id;
        return (
          '<div class="pres-red-item ' +
          (c.submitted ? "is-submitted" : "") +
          '">' +
          '<div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px;">' +
          '<div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">' +
          '<span class="nb-badge nb-badge-dark">' +
          esc(tName) +
          "</span>" +
          '<span class="nb-badge nb-badge-red">Carte #' +
          c.card_number +
          "</span>" +
          '<span class="nb-badge nb-badge-subtle">' +
          esc(c.target_mechanism_label) +
          "</span>" +
          "</div>" +
          '<div style="display:flex; align-items:center; gap:8px;">' +
          '<span class="nb-badge ' +
          (c.submitted ? "nb-badge-blue" : "nb-badge-subtle") +
          '">' +
          (c.submitted ? (c.is_autofilled ? "Auto-rempli ✓" : "Reçu ✓") : "Manquant (ignoré si vide)") +
          "</span>" +
          '<button type="button" class="nb-btn nb-btn-sm nb-btn-subtle" data-edit-red="' +
          c.card_number +
          '">' +
          (c.submitted ? "Relire / Corriger" : "Saisir") +
          "</button>" +
          "</div>" +
          "</div>" +
          '<div style="font-size:0.82rem; color:var(--ink-muted);">Thème : ' +
          esc(c.theme) +
          "</div>" +
          (c.submitted
            ? '<div style="padding-top:6px; border-top:1px solid var(--bg-subtle);">' +
              '<div style="font-weight:700; font-size:0.94rem;">' +
              esc(c.title) +
              "</div>" +
              '<p style="font-size:0.85rem; margin-top:2px;">' +
              esc(c.body) +
              "</p>" +
              '<div style="font-family:var(--font-mono); font-size:0.75rem; color:var(--ink-muted); margin-top:3px;">Source : ' +
              esc(c.source) +
              "</div>" +
              "</div>"
            : "") +
          "</div>"
        );
      })
      .join("");

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-red">Phase 3 · Red Team (30 min)</span>' +
      '<h2 style="margin-top:4px;">Soumissions reçues : ' +
      rt.submitted_count +
      " / " +
      rt.total_expected +
      "</h2>" +
      "</div>" +
      '<div style="display:flex; gap:8px;">' +
      '<button type="button" id="cta-to-transition-blue" class="nb-btn nb-btn-sm nb-btn-yellow">Transition Blue Team →</button>' +
      '<button type="button" id="cta-to-blue" class="nb-btn nb-btn-sm nb-btn-blue">Lancer Blue Team →</button>' +
      "</div>" +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div class="pres-red-list">' +
      cardsHtml +
      "</div>" +
      "</div>";

    document.getElementById("cta-to-transition-blue").addEventListener("click", function () {
      changePhase("TRANSITION", { transition_to: "BLUE_TEAM" });
    });
    document.getElementById("cta-to-blue").addEventListener("click", function () {
      changePhase("BLUE_TEAM");
    });

    els.mainPanel.querySelectorAll("[data-edit-red]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var cNum = parseInt(btn.getAttribute("data-edit-red"), 10);
        var card = (rt.cards || []).find(function (x) {
          return x.card_number === cNum;
        });
        if (!card) return;
        openPostEditModal({
          heading: "Carte #" + card.card_number + " — Équipe " + card.team_id,
          title: card.title,
          body: card.body,
          source: card.source,
          onSave: function (vals) {
            return presApi("api/presenter/red/edit", {
              card_number: card.card_number,
              title: vals.title,
              body: vals.body,
              source: vals.source,
            });
          },
        });
      });
    });
  }

  function renderBlueTeamPanel() {
    var bt = state.blue_team || { subphase: "VOTING", post_index: 0, total_posts: 0, posts: [] };
    var posts = bt.posts || [];
    var current = posts[bt.post_index];
    var teams = state.teams || [];
    var teamsById = {};
    teams.forEach(function (t) {
      teamsById[t.id] = t;
    });

    if (!current) {
      els.mainPanel.innerHTML =
        '<div class="presenter-section-head">' +
        '<div><span class="nb-badge nb-badge-blue">Phase 4 · Blue Team</span><h2 style="margin-top:4px;">0 passage généré (aucun post Red Team soumis)</h2></div>' +
        '<button type="button" id="btn-empty-to-reveal" class="nb-btn nb-btn-sm nb-btn-yellow">Aller au Grand Reveal →</button>' +
        "</div>" +
        '<div class="pres-panel-scroll">' +
        '<div class="nb-card-sm" style="padding:18px; display:flex; flex-direction:column; gap:10px;">' +
        "<p>Aucun post Red Team n'a été soumis, les passages manquants et leurs vraies infos associées ont donc été ignorés.</p>" +
        '<div style="display:flex; flex-wrap:wrap; gap:10px;">' +
        '<button type="button" id="btn-empty-back-red" class="nb-btn nb-btn-sm nb-btn-subtle">← Retour en Red Team</button>' +
        '<button type="button" id="btn-empty-autofill" class="nb-btn nb-btn-sm nb-btn-yellow">Auto-remplir pour tester</button>' +
        "</div>" +
        "</div>" +
        "</div>";

      document.getElementById("btn-empty-to-reveal").addEventListener("click", function () {
        changePhase("GRAND_REVEAL");
      });
      document.getElementById("btn-empty-back-red").addEventListener("click", function () {
        changePhase("RED_TEAM");
      });
      document.getElementById("btn-empty-autofill").addEventListener("click", async function () {
        await presApi("api/presenter/test", { action: "autofill_posts" });
        await pollState(true);
      });
      return;
    }

    var pillsHtml = posts
      .map(function (p, idx) {
        return (
          '<button type="button" class="passage-pill ' +
          (idx === bt.post_index ? "is-current" : "") +
          '" data-goto-post="' +
          idx +
          '">' +
          (idx + 1) +
          "</button>"
        );
      })
      .join("");

    var subDefs = [
      { id: "VOTING", label: "1. Vote (1m)" },
      { id: "DEFENSE", label: "2. Défense (30s)" },
      { id: "REBUTTAL", label: "3. Contre-att. (45s)" },
      { id: "SCORING", label: "4. Scoring (45s)" },
    ];
    var subBtnsHtml = subDefs
      .map(function (sd) {
        return (
          '<button type="button" class="nb-btn nb-btn-sm ' +
          (bt.subphase === sd.id ? "nb-btn-dark" : "nb-btn-subtle") +
          '" data-subphase="' +
          sd.id +
          '">' +
          sd.label +
          "</button>"
        );
      })
      .join("");

    var nextActionLabel = "Passer en Défense (30 s) →";
    if (bt.subphase === "DEFENSE") nextActionLabel = "Passer en Contre-attaque (45 s) →";
    else if (bt.subphase === "REBUTTAL") nextActionLabel = "Passer au Scoring oral (45 s) →";
    else if (bt.subphase === "SCORING") {
      nextActionLabel =
        bt.post_index + 1 < bt.total_posts
          ? "Info suivante (" + (bt.post_index + 2) + "/" + bt.total_posts + ") →"
          : "Transition vers Grand Reveal →";
    }

    var authorTeam = teamsById[current.author_team_id] || { display_name: "Équipe " + current.author_team_id };
    var activeTeamsList = teams.filter(function (t) {
      return t.joined;
    });
    if (activeTeamsList.length < 2) activeTeamsList = teams;

    var rebuttalOptions = activeTeamsList
      .filter(function (t) {
        return t.id !== current.author_team_id;
      })
      .map(function (t) {
        return (
          '<option value="' +
          t.id +
          '" ' +
          (t.id === current.rebuttal_team_id ? "selected" : "") +
          ">" +
          esc(t.display_name) +
          "</option>"
        );
      })
      .join("");

    var voteRows = activeTeamsList
      .filter(function (t) {
        return t.id !== current.author_team_id;
      })
      .map(function (t) {
        var v = current.votes && current.votes[String(t.id)];
        if (!v) {
          return (
            "<tr><td><strong>" +
            esc(t.display_name) +
            '</strong></td><td><span class="nb-badge nb-badge-subtle">En attente…</span></td><td>—</td><td>—</td></tr>'
          );
        }
        var verdBadge =
          v.verdict === "vrai"
            ? '<span class="nb-badge nb-badge-blue">VRAI</span>'
            : '<span class="nb-badge nb-badge-red">FAUX</span>';
        var pts = 0;
        if (current.is_true && v.verdict === "vrai") pts = 2;
        if (!current.is_true && v.verdict === "faux") {
          pts = 2;
          if (v.mechanism_id === current.target_mechanism_id) pts = 4;
        }
        return (
          "<tr>" +
          "<td><strong>" +
          esc(t.display_name) +
          "</strong></td>" +
          "<td>" +
          verdBadge +
          "</td>" +
          '<td style="font-size:0.8rem;">' +
          esc(v.mechanism_label || "—") +
          "</td>" +
          '<td><span style="font-family:var(--font-mono); font-weight:700;">+' +
          pts +
          " Blue</span></td>" +
          "</tr>"
        );
      })
      .join("");

    var rebuttalTeam = teamsById[current.rebuttal_team_id] || { display_name: "Équipe " + current.rebuttal_team_id };

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-blue">Phase 4 · Blue Team (/stage)</span>' +
      '<h2 style="margin-top:4px;">Passage ' +
      (bt.post_index + 1) +
      " sur " +
      bt.total_posts +
      "</h2>" +
      "</div>" +
      '<button type="button" id="btn-blue-advance" class="nb-btn nb-btn-sm nb-btn-blue">' +
      esc(nextActionLabel) +
      "</button>" +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div class="passage-pills">' +
      pillsHtml +
      "</div>" +
      '<div class="subphase-bar">' +
      subBtnsHtml +
      "</div>" +
      '<div class="pres-secret-banner ' +
      (current.is_true ? "is-true" : "is-fake") +
      '">' +
      '<div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">' +
      '<span class="nb-badge ' +
      (current.is_true ? "nb-badge-blue" : "nb-badge-red") +
      '">' +
      (current.is_true ? "CONFIDENTIEL : VRAIE INFO" : "CONFIDENTIEL : FAKE NEWS (Carte #" + current.card_number + ")") +
      "</span>" +
      (!current.is_true
        ? '<span class="nb-badge nb-badge-dark">Mécanisme cible : ' +
          esc(current.target_mechanism_label) +
          "</span>"
        : "") +
      "</div>" +
      '<button type="button" id="btn-edit-blue-post" class="nb-btn nb-btn-sm nb-btn-subtle">Corriger coquille</button>' +
      "</div>" +
      '<div class="nb-card-sm" style="padding:12px; display:flex; flex-direction:column; gap:6px;">' +
      '<div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; padding-bottom:6px; border-bottom:1px solid var(--bg-subtle);">' +
      '<div><strong>Défense :</strong> <span class="nb-badge nb-badge-blue">' +
      esc(authorTeam.display_name) +
      "</span></div>" +
      '<div style="display:flex; align-items:center; gap:6px;">' +
      '<label for="sel-rebuttal" style="font-weight:700; font-size:0.84rem;">Contre-attaque :</label>' +
      '<select id="sel-rebuttal" class="nb-select" style="width:auto; padding:4px 8px; font-size:0.84rem;">' +
      rebuttalOptions +
      "</select>" +
      "</div>" +
      "</div>" +
      '<div style="font-weight:700; font-size:0.98rem;">' +
      esc(current.title) +
      "</div>" +
      '<p style="font-size:0.84rem; line-height:1.38;">' +
      esc(current.body) +
      "</p>" +
      '<div style="font-family:var(--font-mono); font-size:0.74rem; color:var(--ink-muted);">Source : ' +
      esc(current.source) +
      "</div>" +
      "</div>" +
      "<div>" +
      '<table class="pres-votes-table"><thead><tr><th>Équipe</th><th>Verdict</th><th>Mécanisme</th><th>Gain</th></tr></thead><tbody>' +
      voteRows +
      "</tbody></table>" +
      "</div>" +
      '<div class="bonus-row">' +
      '<button type="button" id="btn-bonus-def" class="nb-btn nb-btn-sm bonus-btn ' +
      (current.defense_bonus > 0 ? "is-awarded-blue" : "nb-btn-subtle") +
      '">+2 pts Défense (' +
      esc(authorTeam.display_name) +
      ")" +
      (current.defense_bonus > 0 ? " ✓" : "") +
      "</button>" +
      '<button type="button" id="btn-bonus-reb" class="nb-btn nb-btn-sm bonus-btn ' +
      (current.rebuttal_bonus > 0 ? "is-awarded-red" : "nb-btn-subtle") +
      '">+3 pts Contre-attaque (' +
      esc(rebuttalTeam.display_name) +
      ")" +
      (current.rebuttal_bonus > 0 ? " ✓" : "") +
      "</button>" +
      "</div>" +
      "</div>";

    document.getElementById("btn-blue-advance").addEventListener("click", async function () {
      if (bt.subphase === "VOTING") {
        await presApi("api/presenter/blue/control", { action: "set_subphase", subphase: "DEFENSE" });
      } else if (bt.subphase === "DEFENSE") {
        await presApi("api/presenter/blue/control", { action: "set_subphase", subphase: "REBUTTAL" });
      } else if (bt.subphase === "REBUTTAL") {
        await presApi("api/presenter/blue/control", { action: "set_subphase", subphase: "SCORING" });
      } else {
        await presApi("api/presenter/blue/control", { action: "next_post" });
      }
      await pollState(true);
    });

    els.mainPanel.querySelectorAll("[data-goto-post]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        await presApi("api/presenter/blue/control", {
          action: "goto_post",
          post_index: parseInt(btn.getAttribute("data-goto-post"), 10),
        });
        await pollState(true);
      });
    });

    els.mainPanel.querySelectorAll("[data-subphase]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        await presApi("api/presenter/blue/control", {
          action: "set_subphase",
          subphase: btn.getAttribute("data-subphase"),
        });
        await pollState(true);
      });
    });

    document.getElementById("sel-rebuttal").addEventListener("change", async function (e) {
      await presApi("api/presenter/blue/control", {
        action: "set_rebuttal_team",
        rebuttal_team_id: parseInt(e.target.value, 10),
      });
      await pollState(true);
    });

    document.getElementById("btn-bonus-def").addEventListener("click", async function () {
      await presApi("api/presenter/blue/control", { action: "toggle_bonus", bonus_type: "defense" });
      await pollState(true);
    });

    document.getElementById("btn-bonus-reb").addEventListener("click", async function () {
      await presApi("api/presenter/blue/control", { action: "toggle_bonus", bonus_type: "rebuttal" });
      await pollState(true);
    });

    document.getElementById("btn-edit-blue-post").addEventListener("click", function () {
      openPostEditModal({
        heading: "Modifier le passage #" + (bt.post_index + 1),
        title: current.title,
        body: current.body,
        source: current.source,
        onSave: function (vals) {
          return presApi("api/presenter/blue/control", {
            action: "edit_post",
            title: vals.title,
            body: vals.body,
            source: vals.source,
          });
        },
      });
    });
  }

  function renderGrandRevealPanel() {
    var rev = state.reveal || { step: 1, distinctions: {} };
    var dist = rev.distinctions || {};
    var teams = state.teams || [];

    var stepBtns = [
      { s: 1, label: "Étape 1 : Vraies Infos" },
      { s: 2, label: "Étape 2 : Top 3 Intox" },
      { s: 3, label: "Étape 3 : Podium Final" },
    ]
      .map(function (it) {
        return (
          '<button type="button" class="nb-btn nb-btn-sm ' +
          (rev.step === it.s ? "nb-btn-yellow" : "nb-btn-subtle") +
          '" data-rev-step="' +
          it.s +
          '">' +
          it.label +
          "</button>"
        );
      })
      .join("");

    var buildOverrideOptions = function (currentOverride) {
      var opts = '<option value="">Automatique (selon le barème)</option>';
      teams.forEach(function (t) {
        opts +=
          '<option value="' +
          t.id +
          '" ' +
          (currentOverride === t.id ? "selected" : "") +
          ">" +
          esc(t.display_name) +
          "</option>";
      });
      return opts;
    };

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-yellow">Phase 5 · Grand Reveal (sur /stage)</span>' +
      '<h2 style="margin-top:4px;">Pilotage des 3 révélations</h2>' +
      "</div>" +
      (rev.step < 3
        ? '<button type="button" id="btn-next-rev" class="nb-btn nb-btn-sm nb-btn-blue">Étape suivante (' +
          (rev.step + 1) +
          "/3) →</button>"
        : '<span class="nb-badge nb-badge-dark">Podium affiché</span>') +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      '<div style="display:flex; flex-wrap:wrap; gap:10px;">' +
      stepBtns +
      "</div>" +
      '<div class="nb-card-sm" style="padding:14px; display:flex; flex-direction:column; gap:12px;">' +
      '<h3 style="font-size:1rem;">Distinctions spéciales (calculées ou arbitrage d\'égalité)</h3>' +
      '<div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">' +
      "<div>" +
      '<label class="nb-label" for="sel-bluff">Meilleur bluff Red Team</label>' +
      '<div style="font-size:0.84rem; margin-bottom:6px;">Actuel : <strong>' +
      esc((dist.best_bluff && dist.best_bluff.display_name) || "—") +
      "</strong></div>" +
      '<select id="sel-bluff" class="nb-select">' +
      buildOverrideOptions(rev.best_bluff_override) +
      "</select>" +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="sel-rebuttal-award">Meilleure réfutation Blue Team</label>' +
      '<div style="font-size:0.84rem; margin-bottom:6px;">Actuel : <strong>' +
      esc((dist.best_rebuttal && dist.best_rebuttal.display_name) || "—") +
      "</strong></div>" +
      '<select id="sel-rebuttal-award" class="nb-select">' +
      buildOverrideOptions(rev.best_rebuttal_override) +
      "</select>" +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>";

    els.mainPanel.querySelectorAll("[data-rev-step]").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        await presApi("api/presenter/reveal", {
          step: parseInt(btn.getAttribute("data-rev-step"), 10),
        });
        await pollState(true);
      });
    });

    var nextBtn = document.getElementById("btn-next-rev");
    if (nextBtn) {
      nextBtn.addEventListener("click", async function () {
        await presApi("api/presenter/reveal", { step: rev.step + 1 });
        await pollState(true);
      });
    }

    document.getElementById("sel-bluff").addEventListener("change", async function (e) {
      await presApi("api/presenter/reveal", {
        best_bluff_override: e.target.value || null,
      });
      await pollState(true);
    });

    document.getElementById("sel-rebuttal-award").addEventListener("change", async function (e) {
      await presApi("api/presenter/reveal", {
        best_rebuttal_override: e.target.value || null,
      });
      await pollState(true);
    });
  }

  // ------------------------------------------------------------------
  // JSON Data Viewer & Editor (data/workshop_data.json)
  // ------------------------------------------------------------------
  async function loadEditorData(forceRender) {
    try {
      var res = await EVOX.api("api/presenter/data", {
        method: "GET",
        headers: { "X-Presenter-Pin": getSavedPin() },
      });
      editorData = res.data;
      if (forceRender && dataEditorOpen) {
        renderDataEditorPanel();
      }
    } catch (err) {
      EVOX.toast(err.message, true);
    }
  }

  function downloadWorkshopJson() {
    if (!editorData) return;
    var blob = new Blob([JSON.stringify(editorData, null, 2) + "\n"], {
      type: "application/json;charset=utf-8",
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "workshop_data.json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function bindDataInputUpdates() {
    els.mainPanel.querySelectorAll("[data-jpath]").forEach(function (el) {
      var handler = function () {
        if (!editorData) return;
        var path = el.getAttribute("data-jpath").split(".");
        var type = el.getAttribute("data-jtype") || "str";
        var val = el.value;
        if (type === "int") val = parseInt(val, 10) || 0;
        else if (type === "bool") val = val === "true";

        var obj = editorData;
        for (var i = 0; i < path.length - 1; i++) {
          var key = /^\d+$/.test(path[i]) ? parseInt(path[i], 10) : path[i];
          obj = obj[key];
        }
        var lastKey = path[path.length - 1];
        if (/^\d+$/.test(lastKey)) lastKey = parseInt(lastKey, 10);
        obj[lastKey] = val;
      };
      el.addEventListener("input", handler);
      el.addEventListener("change", handler);
    });
  }

  async function saveEditorData(resetSession) {
    if (!editorData) return;
    if (dataEditorTab === "raw") {
      var rawEl = document.getElementById("data-raw-textarea");
      if (rawEl) {
        try {
          editorData = JSON.parse(rawEl.value);
        } catch (parseErr) {
          EVOX.toast("JSON invalide : " + parseErr.message, true);
          return;
        }
      }
    }

    try {
      var res = await presApi("api/presenter/data", {
        data: editorData,
        reset_session: Boolean(resetSession),
      });
      editorData = res.data;
      EVOX.toast(
        resetSession
          ? "workshop_data.json enregistré et session réinitialisée !"
          : "workshop_data.json enregistré et synchronisé !"
      );
      lastMainSig = "";
      if (dataEditorOpen) renderDataEditorPanel();
      await pollState(false);
    } catch (err) {
      EVOX.toast(err.message, true);
    }
  }

  function renderDataEditorPanel() {
    if (!editorData) {
      els.mainPanel.innerHTML =
        '<div class="presenter-section-head"><div><h2>Chargement de data/workshop_data.json…</h2></div></div>';
      loadEditorData(true);
      return;
    }

    var tabs = [
      { id: "general", label: "Général & Chronos" },
      { id: "icebreaker", label: "Brise-glace (" + (editorData.icebreaker || []).length + ")" },
      { id: "mechanisms", label: "Mécanismes (" + (editorData.mechanisms || []).length + ")" },
      { id: "red_cards", label: "Cartes Red Team (" + (editorData.red_cards || []).length + ")" },
      { id: "true_infos", label: "Vraies Infos (" + (editorData.true_infos || []).length + ")" },
      { id: "raw", label: "{ } JSON Brut" },
    ];

    var tabsHtml = tabs
      .map(function (t) {
        return (
          '<button type="button" class="nb-btn nb-btn-sm ' +
          (dataEditorTab === t.id ? "nb-btn-dark" : "nb-btn-subtle") +
          '" data-dtab="' +
          t.id +
          '">' +
          esc(t.label) +
          "</button>"
        );
      })
      .join("");

    var bodyHtml = "";
    var ws = editorData.workshop || {};
    var ds = ws.durations_sec || {};

    if (dataEditorTab === "general") {
      bodyHtml =
        '<div class="data-item-card">' +
        '<h3 style="font-size:1rem;">Informations de l\'atelier</h3>' +
        '<div class="data-form-grid">' +
        '<div><label class="nb-label">Titre</label><input class="nb-input" data-jpath="workshop.title" value="' +
        esc(ws.title || "") +
        '"></div>' +
        '<div><label class="nb-label">Édition</label><input class="nb-input" data-jpath="workshop.edition" value="' +
        esc(ws.edition || "") +
        '"></div>' +
        '<div><label class="nb-label">Lien court affiché</label><input class="nb-input" data-jpath="workshop.short_url" value="' +
        esc(ws.short_url || "") +
        '"></div>' +
        "</div>" +
        "</div>" +
        '<div class="data-item-card">' +
        '<h3 style="font-size:1rem;">Durées des chronos (en secondes)</h3>' +
        '<div class="data-form-grid">' +
        '<div><label class="nb-label">Red Team (défaut 1800 = 30m)</label><input type="number" min="5" max="7200" class="nb-input" data-jtype="int" data-jpath="workshop.durations_sec.red_team" value="' +
        esc(ds.red_team) +
        '"></div>' +
        '<div><label class="nb-label">Blue · Vote (défaut 60)</label><input type="number" min="5" max="7200" class="nb-input" data-jtype="int" data-jpath="workshop.durations_sec.blue_voting" value="' +
        esc(ds.blue_voting) +
        '"></div>' +
        '<div><label class="nb-label">Blue · Défense (défaut 30)</label><input type="number" min="5" max="7200" class="nb-input" data-jtype="int" data-jpath="workshop.durations_sec.blue_defense" value="' +
        esc(ds.blue_defense) +
        '"></div>' +
        '<div><label class="nb-label">Blue · Contre-attaque (défaut 45)</label><input type="number" min="5" max="7200" class="nb-input" data-jtype="int" data-jpath="workshop.durations_sec.blue_rebuttal" value="' +
        esc(ds.blue_rebuttal) +
        '"></div>' +
        '<div><label class="nb-label">Blue · Scoring (défaut 45)</label><input type="number" min="5" max="7200" class="nb-input" data-jtype="int" data-jpath="workshop.durations_sec.blue_scoring" value="' +
        esc(ds.blue_scoring) +
        '"></div>' +
        "</div>" +
        "</div>";
    } else if (dataEditorTab === "icebreaker") {
      bodyHtml = (editorData.icebreaker || [])
        .map(function (q, i) {
          return (
            '<div class="data-item-card">' +
            '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
            '<span class="nb-badge nb-badge-dark">Affirmation ' +
            esc(q.code) +
            "</span>" +
            '<div style="display:flex; align-items:center; gap:8px;">' +
            '<label class="nb-label" style="margin:0;">Code</label>' +
            '<input class="nb-input" style="width:90px; padding:5px 8px;" data-jpath="icebreaker.' +
            i +
            '.code" value="' +
            esc(q.code) +
            '">' +
            '<label class="nb-label" style="margin:0;">Verdict</label>' +
            '<select class="nb-select" style="width:120px; padding:5px 8px;" data-jtype="bool" data-jpath="icebreaker.' +
            i +
            '.verdict">' +
            '<option value="true" ' +
            (q.verdict ? "selected" : "") +
            ">VRAI</option>" +
            '<option value="false" ' +
            (!q.verdict ? "selected" : "") +
            ">FAUX</option>" +
            "</select>" +
            "</div>" +
            "</div>" +
            '<div><label class="nb-label">Énoncé</label><textarea class="nb-textarea" rows="2" data-jpath="icebreaker.' +
            i +
            '.statement">' +
            esc(q.statement) +
            "</textarea></div>" +
            '<div><label class="nb-label">Explication (mémo régie)</label><textarea class="nb-textarea" rows="2" data-jpath="icebreaker.' +
            i +
            '.explanation">' +
            esc(q.explanation) +
            "</textarea></div>" +
            "</div>"
          );
        })
        .join("");
    } else if (dataEditorTab === "mechanisms") {
      bodyHtml = (editorData.mechanisms || [])
        .map(function (m, i) {
          return (
            '<div class="data-item-card">' +
            '<div class="data-form-grid">' +
            '<div><label class="nb-label">Identifiant technique (slug)</label><input class="nb-input" style="font-family:var(--font-mono); background:var(--bg-subtle);" value="' +
            esc(m.id) +
            '" readonly></div>' +
            '<div><label class="nb-label">Libellé affiché aux joueurs</label><input class="nb-input" data-jpath="mechanisms.' +
            i +
            '.label" value="' +
            esc(m.label) +
            '"></div>' +
            "</div>" +
            "</div>"
          );
        })
        .join("");
    } else if (dataEditorTab === "red_cards") {
      var mechs = editorData.mechanisms || [];
      bodyHtml = (editorData.red_cards || [])
        .map(function (c, i) {
          var mechOpts = mechs
            .map(function (m) {
              return (
                '<option value="' +
                esc(m.id) +
                '" ' +
                (c.target_mechanism_id === m.id ? "selected" : "") +
                ">" +
                esc(m.label) +
                "</option>"
              );
            })
            .join("");
          var sp = c.sample_post || {};
          if (!Array.isArray(c.raw_facts)) c.raw_facts = [];
          var rf = c.raw_facts;
          return (
            '<div class="data-item-card">' +
            '<div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px;">' +
            '<div style="display:flex; gap:6px; align-items:center;">' +
            '<span class="nb-badge nb-badge-dark">Équipe ' +
            c.team_id +
            "</span>" +
            '<span class="nb-badge nb-badge-red">Carte #' +
            c.card_number +
            "</span>" +
            "</div>" +
            '<div style="display:flex; align-items:center; gap:8px;">' +
            '<label class="nb-label" style="margin:0;">Mécanisme cible :</label>' +
            '<select class="nb-select" style="width:auto; padding:5px 10px; font-size:0.86rem;" data-jpath="red_cards.' +
            i +
            '.target_mechanism_id">' +
            mechOpts +
            "</select>" +
            "</div>" +
            "</div>" +
            '<div><label class="nb-label">Thème</label><input class="nb-input" data-jpath="red_cards.' +
            i +
            '.theme" value="' +
            esc(c.theme) +
            '"></div>' +
            '<div class="data-form-grid">' +
            '<div><label class="nb-label">Contrainte 1</label><textarea class="nb-textarea" rows="3" data-jpath="red_cards.' +
            i +
            '.constraint_1">' +
            esc(c.constraint_1) +
            "</textarea></div>" +
            '<div><label class="nb-label">Contrainte 2 (Ton & Source)</label><textarea class="nb-textarea" rows="3" data-jpath="red_cards.' +
            i +
            '.constraint_2">' +
            esc(c.constraint_2) +
            "</textarea></div>" +
            "</div>" +
            '<div><label class="nb-label">Piste d\'amorce</label><textarea class="nb-textarea" rows="2" data-jpath="red_cards.' +
            i +
            '.hint">' +
            esc(c.hint) +
            "</textarea></div>" +
            '<div class="data-form-grid">' +
            '<div><label class="nb-label">Chiffre réel #1</label><textarea class="nb-textarea" rows="3" data-jpath="red_cards.' +
            i +
            '.raw_facts.0">' +
            esc(rf[0] || "") +
            "</textarea></div>" +
            '<div><label class="nb-label">Chiffre réel #2</label><textarea class="nb-textarea" rows="3" data-jpath="red_cards.' +
            i +
            '.raw_facts.1">' +
            esc(rf[1] || "") +
            "</textarea></div>" +
            "</div>" +
            '<details style="border:1.5px dashed #000; border-radius:4px; padding:8px 10px; background:#fff;">' +
            '<summary style="font-family:var(--font-display); font-weight:700; cursor:pointer; font-size:0.86rem;">Exemple auto-rempli (sample_post)</summary>' +
            '<div style="display:flex; flex-direction:column; gap:8px; margin-top:8px;">' +
            '<div><label class="nb-label">Titre exemple</label><input class="nb-input" data-jpath="red_cards.' +
            i +
            '.sample_post.title" value="' +
            esc(sp.title || "") +
            '"></div>' +
            '<div><label class="nb-label">Texte exemple</label><textarea class="nb-textarea" rows="3" data-jpath="red_cards.' +
            i +
            '.sample_post.body">' +
            esc(sp.body || "") +
            "</textarea></div>" +
            '<div><label class="nb-label">Source exemple</label><input class="nb-input" data-jpath="red_cards.' +
            i +
            '.sample_post.source" value="' +
            esc(sp.source || "") +
            '"></div>' +
            "</div>" +
            "</details>" +
            "</div>"
          );
        })
        .join("");
    } else if (dataEditorTab === "true_infos") {
      bodyHtml = (editorData.true_infos || [])
        .map(function (ti, i) {
          return (
            '<div class="data-item-card">' +
            '<span class="nb-badge nb-badge-blue" style="align-self:flex-start;">Équipe ' +
            ti.team_id +
            " · Vraie Info</span>" +
            '<div><label class="nb-label">Titre</label><input class="nb-input" data-jpath="true_infos.' +
            i +
            '.title" value="' +
            esc(ti.title) +
            '"></div>' +
            '<div><label class="nb-label">Texte complet</label><textarea class="nb-textarea" rows="3" data-jpath="true_infos.' +
            i +
            '.body">' +
            esc(ti.body) +
            "</textarea></div>" +
            '<div><label class="nb-label">Source</label><input class="nb-input" data-jpath="true_infos.' +
            i +
            '.source" value="' +
            esc(ti.source) +
            '"></div>' +
            "</div>"
          );
        })
        .join("");
    } else {
      bodyHtml =
        '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
        '<span style="font-size:0.84rem; color:var(--ink-muted);">Édition directe du fichier <code>data/workshop_data.json</code> (validé à l\'enregistrement).</span>' +
        '<div style="display:flex; gap:8px;">' +
        '<button type="button" id="btn-data-copy" class="nb-btn nb-btn-sm nb-btn-subtle">Copier JSON</button>' +
        '<button type="button" id="btn-data-download" class="nb-btn nb-btn-sm nb-btn-subtle">Télécharger .json</button>' +
        "</div>" +
        "</div>" +
        '<textarea id="data-raw-textarea" class="data-raw-textarea" spellcheck="false">' +
        esc(JSON.stringify(editorData, null, 2)) +
        "</textarea>";
    }

    els.mainPanel.innerHTML =
      '<div class="presenter-section-head">' +
      "<div>" +
      '<span class="nb-badge nb-badge-blue">data/workshop_data.json</span>' +
      '<h2 style="margin-top:4px;">Visualisation &amp; Édition des données</h2>' +
      "</div>" +
      '<div style="display:flex; flex-wrap:wrap; gap:8px;">' +
      '<button type="button" id="btn-data-reload" class="nb-btn nb-btn-sm nb-btn-subtle">Recharger</button>' +
      '<button type="button" id="btn-data-save" class="nb-btn nb-btn-sm nb-btn-blue">Enregistrer</button>' +
      '<button type="button" id="btn-data-save-reset" class="nb-btn nb-btn-sm nb-btn-yellow" title="Enregistre le JSON et remet la session à zéro">Enregistrer &amp; Reset</button>' +
      '<button type="button" id="btn-data-close" class="nb-btn nb-btn-sm nb-btn-dark">← Retour Régie</button>' +
      "</div>" +
      "</div>" +
      '<div class="data-subtabs">' +
      tabsHtml +
      "</div>" +
      '<div class="pres-panel-scroll">' +
      bodyHtml +
      "</div>";

    els.mainPanel.querySelectorAll("[data-dtab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (dataEditorTab === "raw") {
          var rawEl = document.getElementById("data-raw-textarea");
          if (rawEl) {
            try {
              editorData = JSON.parse(rawEl.value);
            } catch (e) {
              EVOX.toast("Corrigez la syntaxe JSON avant de changer d'onglet : " + e.message, true);
              return;
            }
          }
        }
        dataEditorTab = btn.getAttribute("data-dtab");
        renderDataEditorPanel();
      });
    });

    bindDataInputUpdates();

    document.getElementById("btn-data-reload").addEventListener("click", function () {
      loadEditorData(true);
      EVOX.toast("Données rechargées depuis workshop_data.json");
    });
    document.getElementById("btn-data-save").addEventListener("click", function () {
      saveEditorData(false);
    });
    document.getElementById("btn-data-save-reset").addEventListener("click", function () {
      saveEditorData(true);
    });
    document.getElementById("btn-data-close").addEventListener("click", function () {
      dataEditorOpen = false;
      lastMainSig = "";
      render(true);
    });

    var copyBtn = document.getElementById("btn-data-copy");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        var rawEl = document.getElementById("data-raw-textarea");
        if (rawEl && navigator.clipboard) {
          navigator.clipboard.writeText(rawEl.value).then(function () {
            EVOX.toast("JSON copié dans le presse-papiers !");
          });
        }
      });
    }
    var dlBtn = document.getElementById("btn-data-download");
    if (dlBtn) {
      dlBtn.addEventListener("click", downloadWorkshopJson);
    }
  }

  // ------------------------------------------------------------------
  // Live Scoreboard Sidebar
  // ------------------------------------------------------------------
  function renderScoreboard() {
    var standings = (state.reveal && state.reveal.standings) || [];
    var rows = standings
      .map(function (s) {
        return (
          '<tr style="' +
          (s.is_active ? "" : "opacity:0.55;") +
          '">' +
          "<td><strong>#" +
          s.rank +
          "</strong></td>" +
          "<td><strong>" +
          esc(s.display_name) +
          "</strong></td>" +
          "<td>" +
          s.blue_pts +
          "</td>" +
          "<td>" +
          s.red_pts +
          "</td>" +
          "<td>" +
          s.oral_pts +
          "</td>" +
          '<td><span class="nb-badge nb-badge-dark">' +
          s.total_pts +
          " pts</span></td>" +
          "</tr>"
        );
      })
      .join("");

    els.scoreBody.innerHTML = rows;
  }

  async function changePhase(targetPhase, extraBody) {
    try {
      await presApi(
        "api/presenter/phase",
        Object.assign({ phase: targetPhase }, extraBody || {})
      );
      await pollState(true);
    } catch (err) {
      EVOX.toast(err.message, true);
    }
  }

  function render(force) {
    if (!state) return;
    updateTopBar();

    if (dataEditorOpen) {
      if (force || lastMainSig !== "__DATA_EDITOR__") {
        lastMainSig = "__DATA_EDITOR__";
        renderDataEditorPanel();
      }
      var sideSigData = JSON.stringify(state.reveal ? state.reveal.standings : []);
      if (force || sideSigData !== lastSidebarSig) {
        lastSidebarSig = sideSigData;
        renderScoreboard();
      }
      return;
    }

    var activeEl = document.activeElement;
    var inputFocused =
      activeEl &&
      (activeEl.tagName === "SELECT" || activeEl.tagName === "INPUT") &&
      els.mainPanel.contains(activeEl);

    var mainSig = JSON.stringify({
      phase: state.phase,
      transition: state.transition,
      teams: state.teams,
      icebreaker: state.icebreaker,
      red_team: state.red_team,
      blue_team: state.blue_team,
      reveal_step: state.reveal ? state.reveal.step : 1,
      bluff_ov: state.reveal ? state.reveal.best_bluff_override : null,
      reb_ov: state.reveal ? state.reveal.best_rebuttal_override : null,
      dist: state.reveal ? state.reveal.distinctions : null,
    });

    if ((force || mainSig !== lastMainSig) && !inputFocused) {
      lastMainSig = mainSig;
      if (state.phase === "LOBBY") renderLobbyPanel();
      else if (state.phase === "TRANSITION") renderTransitionPanel();
      else if (state.phase === "ICEBREAKER") renderIcebreakerPanel();
      else if (state.phase === "RED_TEAM") renderRedTeamPanel();
      else if (state.phase === "BLUE_TEAM") renderBlueTeamPanel();
      else if (state.phase === "GRAND_REVEAL") renderGrandRevealPanel();
    }

    var sideSig = JSON.stringify(state.reveal ? state.reveal.standings : []);
    if (force || sideSig !== lastSidebarSig) {
      lastSidebarSig = sideSig;
      renderScoreboard();
    }
  }

  async function pollState(forceRender) {
    if (pollBusy && !forceRender) return;
    pollBusy = true;
    try {
      var data = await EVOX.api("api/state?role=presenter", {
        headers: { "X-Presenter-Pin": getSavedPin() },
      });
      state = data;
      showAuthScreen(false);
      EVOX.Timer.sync(data.server_now_ts, data.timer);
      render(Boolean(forceRender));
    } catch (err) {
      if (err.status === 401) {
        showAuthScreen(true);
      }
    } finally {
      pollBusy = false;
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    els.authWrap = document.getElementById("pres-auth-wrap");
    els.appWrap = document.getElementById("pres-app-wrap");
    els.pinForm = document.getElementById("pres-pin-form");
    els.pinInput = document.getElementById("pres-pin-input");
    els.logoAuth = document.getElementById("pres-logo-auth");
    els.logoTop = document.getElementById("pres-logo-top");
    els.phaseNav = document.getElementById("pres-phase-nav");
    els.timerDisplay = document.getElementById("pres-timer-display");
    els.btnTimerStart = document.getElementById("btn-timer-start");
    els.btnTimerPause = document.getElementById("btn-timer-pause");
    els.btnTimerReset = document.getElementById("btn-timer-reset");
    els.btnLogout = document.getElementById("btn-pres-logout");
    els.presGrid = document.getElementById("pres-grid");
    els.btnToggleData = document.getElementById("btn-toggle-data-editor");
    els.mainPanel = document.getElementById("pres-main-panel");
    els.scoreBody = document.getElementById("pres-score-body");
    els.modalRoot = document.getElementById("pres-modal-root");

    if (els.logoAuth) els.logoAuth.innerHTML = EVOX.logoHTML("black");
    if (els.logoTop) els.logoTop.innerHTML = EVOX.logoHTML("black");

    els.pinForm.addEventListener("submit", async function (e) {
      e.preventDefault();
      var pin = els.pinInput.value.trim();
      if (!pin) return;
      try {
        await EVOX.api("api/presenter/auth", {
          method: "POST",
          body: { pin: pin },
        });
        savePin(pin);
        els.pinInput.value = "";
        EVOX.toast("Connecté à la régie !");
        await pollState(true);
      } catch (err) {
        EVOX.toast(err.message, true);
      }
    });

    els.btnLogout.addEventListener("click", async function () {
      clearPin();
      await EVOX.api("api/presenter/logout", { method: "POST" }).catch(function () {});
      showAuthScreen(true);
    });

    els.phaseNav.querySelectorAll("[data-phase]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        dataEditorOpen = false;
        changePhase(btn.getAttribute("data-phase"));
      });
    });

    if (els.btnToggleData) {
      els.btnToggleData.addEventListener("click", function () {
        dataEditorOpen = !dataEditorOpen;
        lastMainSig = "";
        if (dataEditorOpen && !editorData) {
          loadEditorData(true);
        }
        render(true);
      });
    }

    els.btnTimerStart.addEventListener("click", async function () {
      await presApi("api/presenter/timer", { action: "start" });
      await pollState(true);
    });
    els.btnTimerPause.addEventListener("click", async function () {
      await presApi("api/presenter/timer", { action: "pause" });
      await pollState(true);
    });
    els.btnTimerReset.addEventListener("click", async function () {
      await presApi("api/presenter/timer", { action: "reset", auto_start: false });
      await pollState(true);
    });

    document.getElementById("test-btn-5s").addEventListener("click", async function () {
      await presApi("api/presenter/test", { action: "finish_timer_5s" });
      EVOX.toast("Chrono ramené à 5 s.");
      await pollState(true);
    });

    document.getElementById("test-btn-skip").addEventListener("click", async function () {
      await presApi("api/presenter/test", { action: "skip_step" });
      EVOX.toast("Étape suivante forcée.");
      await pollState(true);
    });

    document.getElementById("test-btn-autofill").addEventListener("click", async function () {
      var res = await presApi("api/presenter/test", { action: "autofill_posts" });
      EVOX.toast("Posts complétés (" + (res.filled || 0) + " ajoutés).");
      await pollState(true);
    });

    document.getElementById("test-btn-simvotes").addEventListener("click", async function () {
      await presApi("api/presenter/test", { action: "simulate_votes" });
      EVOX.toast("Votes simulés pour l'étape active.");
      await pollState(true);
    });

    document.getElementById("test-btn-reset").addEventListener("click", function () {
      openResetConfirmModal();
    });

    setInterval(refreshTimerUI, 200);
    pollState(true);
    setInterval(function () {
      pollState(false);
    }, 1500);
  });
})();
