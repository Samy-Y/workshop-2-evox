(function () {
  "use strict";

  var EVOX = window.EVOX;
  var esc = EVOX.esc;

  var KEY_TEAM_ID = "evox_team_id";
  var KEY_TOKEN = "evox_team_token";
  var KEY_DRAFT_PREFIX = "evox_red_draft_";

  var state = null;
  var selectedSlot = null;
  var editingLobbyProfile = false;
  var formMembersList = [];
  var activeRedTab = 0; // 0 = Card 1, 1 = Card 2, 2 = True Info
  var pendingBlueFauxOpen = false;
  var currentScreenKey = "";
  var lastSoundPhaseKey = null;
  var pollBusy = false;

  var els = {};

  function getSavedTeamId() {
    var v = localStorage.getItem(KEY_TEAM_ID);
    var n = v ? parseInt(v, 10) : null;
    return n >= 1 && n <= 4 ? n : null;
  }

  function getSavedToken() {
    return localStorage.getItem(KEY_TOKEN) || "";
  }

  function saveCredentials(teamId, token) {
    localStorage.setItem(KEY_TEAM_ID, String(teamId));
    localStorage.setItem(KEY_TOKEN, String(token));
  }

  function clearCredentials() {
    localStorage.removeItem(KEY_TEAM_ID);
    localStorage.removeItem(KEY_TOKEN);
    for (var i = 1; i <= 8; i++) {
      localStorage.removeItem(KEY_DRAFT_PREFIX + i);
    }
  }

  function getDraft(cardNumber, fallbackSub) {
    var raw = localStorage.getItem(KEY_DRAFT_PREFIX + cardNumber);
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch (_e) {
        // ignore
      }
    }
    return {
      title: (fallbackSub && fallbackSub.title) || "",
      body: (fallbackSub && fallbackSub.body) || "",
      source: (fallbackSub && fallbackSub.source) || "",
    };
  }

  function saveDraft(cardNumber, draftObj) {
    localStorage.setItem(KEY_DRAFT_PREFIX + cardNumber, JSON.stringify(draftObj));
  }

  function updateHeader() {
    if (!state) return;
    var myTeam = state.my_team;
    if (myTeam && myTeam.joined && myTeam.token_valid) {
      els.teamPill.textContent = "Éq. " + myTeam.id + " · " + myTeam.display_name;
      els.teamPill.classList.remove("hidden");
    } else {
      els.teamPill.classList.add("hidden");
    }

    var showTimer =
      state.phase === "RED_TEAM" ||
      state.phase === "BLUE_TEAM" ||
      (state.timer && (state.timer.running || state.timer.remaining_sec > 0));

    if (showTimer) {
      els.timerPill.classList.remove("hidden");
      refreshTimerUI();
    } else {
      els.timerPill.classList.add("hidden");
    }
  }

  function refreshTimerUI() {
    if (!els.timerPill || els.timerPill.classList.contains("hidden")) return;
    var rem = EVOX.Timer.getRemaining();
    els.timerPill.textContent = EVOX.Timer.formatMMSS(rem);
    els.timerPill.classList.toggle("is-urgent", EVOX.Timer.running && rem > 0 && rem <= 10);
  }

  function computeScreenKey(s) {
    var myTeam = s.my_team;
    var isJoined = Boolean(myTeam && myTeam.joined && myTeam.token_valid);

    if (!isJoined) {
      return "UNJOINED:" + (selectedSlot || "grid");
    }
    if (s.phase === "LOBBY") {
      return editingLobbyProfile ? "LOBBY:edit" : "LOBBY:joined";
    }
    if (s.phase === "TRANSITION") {
      var tr = s.transition || {};
      return "TRANSITION:" + (tr.to || "") + ":" + (tr.label || "");
    }
    if (s.phase === "ICEBREAKER") {
      var qIdx = s.icebreaker ? s.icebreaker.index : 0;
      return "ICEBREAKER:" + qIdx;
    }
    if (s.phase === "RED_TEAM") {
      return "RED_TEAM:tab_" + activeRedTab;
    }
    if (s.phase === "BLUE_TEAM") {
      var bt = s.blue_team || {};
      var postId = bt.post ? bt.post.id : "none";
      return "BLUE_TEAM:" + postId + ":" + bt.subphase + ":" + (bt.is_my_post ? "mine" : "voter");
    }
    if (s.phase === "GRAND_REVEAL") {
      var step = s.reveal ? s.reveal.step : 1;
      return "GRAND_REVEAL:" + step;
    }
    return s.phase;
  }

  // ------------------------------------------------------------------
  // Lobby Slot Grid + Instant Live Occupation Sync + 1-by-1 Member Adder
  // ------------------------------------------------------------------
  function buildSlotButtonsHTML(teams) {
    return teams
      .map(function (t) {
        var canClaim = !t.joined || t.owns_slot || t.device_free;
        var cls = "slot-btn";
        if (t.owns_slot) cls += " is-mine";
        else if (!canClaim) cls += " is-occupied";

        var badgeCls = t.owns_slot
          ? "nb-badge-blue"
          : canClaim
          ? "nb-badge-blue"
          : "nb-badge-subtle";
        var badgeTxt = t.owns_slot
          ? "Votre équipe"
          : canClaim
          ? "Libre · " + t.id
          : "Occupé · " + t.id;

        var statusLabel = "Disponible — Toucher pour rejoindre";
        if (t.joined && t.owns_slot) {
          statusLabel = esc(t.display_name) + " (Cet appareil)";
        } else if (t.joined && t.device_free) {
          statusLabel = esc(t.display_name) + " — Reconnecter";
        } else if (t.joined) {
          statusLabel = "Occupé · " + esc(t.display_name);
        }

        return (
          '<button type="button" class="' +
          cls +
          '" data-slot="' +
          t.id +
          '" ' +
          (canClaim ? "" : "disabled") +
          ">" +
          '<span class="nb-badge ' +
          badgeCls +
          '">' +
          badgeTxt +
          "</span>" +
          '<span class="slot-num">' +
          esc(t.slot_label) +
          "</span>" +
          '<span class="slot-status">' +
          statusLabel +
          "</span>" +
          "</button>"
        );
      })
      .join("");
  }

  function bindSlotButtons() {
    els.main.querySelectorAll("[data-slot]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.disabled) return;
        var slotId = parseInt(btn.getAttribute("data-slot"), 10);
        var tObj = ((state && state.teams) || []).find(function (x) {
          return x.id === slotId;
        });
        if (tObj && tObj.joined && !tObj.owns_slot && !tObj.device_free) {
          EVOX.toast("Ce créneau vient d'être pris.", true);
          updateUnjoinedGridLive();
          return;
        }
        selectedSlot = slotId;
        formMembersList = tObj && Array.isArray(tObj.members_list) ? tObj.members_list.slice() : [];
        render(true);
      });
    });
  }

  function updateUnjoinedGridLive() {
    var grid = document.getElementById("lobby-slot-grid");
    if (!grid || !state || !state.teams) return;
    grid.innerHTML = buildSlotButtonsHTML(state.teams);
    bindSlotButtons();
  }

  function renderMemberPills() {
    var wrap = document.getElementById("member-pills-wrap");
    if (!wrap) return;
    if (!formMembersList.length) {
      wrap.innerHTML =
        '<span style="font-size:0.82rem; color:var(--ink-muted);">Aucun joueur ajouté pour l\'instant.</span>';
      return;
    }
    wrap.innerHTML = formMembersList
      .map(function (m, idx) {
        return (
          '<span class="member-pill">' +
          "<span>" +
          esc(m) +
          "</span>" +
          '<button type="button" class="member-pill-rm" data-rm-member="' +
          idx +
          '" aria-label="Retirer">×</button>' +
          "</span>"
        );
      })
      .join("");

    wrap.querySelectorAll("[data-rm-member]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var idx = parseInt(btn.getAttribute("data-rm-member"), 10);
        formMembersList.splice(idx, 1);
        renderMemberPills();
      });
    });
  }

  function addSingleMemberFromInput(focusAfter) {
    var inp = document.getElementById("inp-member-single");
    if (!inp) return false;
    var val = inp.value.replace(/\s+/g, " ").trim().slice(0, 45);
    if (!val) return false;
    if (formMembersList.length >= 8) {
      EVOX.toast("Maximum 8 joueurs par équipe.", true);
      return false;
    }
    formMembersList.push(val);
    inp.value = "";
    renderMemberPills();
    if (focusAfter) inp.focus();
    return true;
  }

  function renderUnjoined() {
    var teams = (state && state.teams) || [];
    if (!selectedSlot) {
      els.main.innerHTML =
        '<div class="player-screen">' +
        "<div>" +
        '<span class="nb-badge nb-badge-dark">Workshop #2 · E-VOX</span>' +
        '<h1 style="font-size:1.5rem; margin-top:8px;">Choisissez votre équipe</h1>' +
        '<p style="color:var(--ink-muted); font-size:0.9rem; margin-top:4px;">1 représentant connecté par table.</p>' +
        "</div>" +
        '<div id="lobby-slot-grid" class="slot-grid">' +
        buildSlotButtonsHTML(teams) +
        "</div>" +
        "</div>";

      bindSlotButtons();
      return;
    }

    var slotObj = teams.find(function (t) {
      return t.id === selectedSlot;
    }) || { id: selectedSlot, slot_label: "Équipe " + selectedSlot, name: "", members_list: [] };

    if (!editingLobbyProfile && slotObj.joined && !slotObj.owns_slot && !slotObj.device_free) {
      selectedSlot = null;
      EVOX.toast("Ce créneau vient d'être pris par un autre téléphone.", true);
      render(true);
      return;
    }

    els.main.innerHTML =
      '<div class="player-screen">' +
      '<div class="nb-card lobby-form-card">' +
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
      '<span class="nb-badge nb-badge-blue">' +
      esc(slotObj.slot_label) +
      "</span>" +
      '<button type="button" id="btn-back-slots" class="nb-btn nb-btn-sm nb-btn-subtle">Retour</button>' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="inp-team-name">Nom de l\'équipe</label>' +
      '<input id="inp-team-name" class="nb-input" type="text" maxlength="50" placeholder="Ex : Les Décodeurs" value="' +
      esc(slotObj.name || "") +
      '">' +
      "</div>" +
      "<div>" +
      '<label class="nb-label" for="inp-member-single">Joueurs (ajoutez un nom à la fois)</label>' +
      '<div class="member-adder-row">' +
      '<input id="inp-member-single" class="nb-input" type="text" maxlength="45" placeholder="Ex : Nour Eddine">' +
      '<button type="button" id="btn-add-member" class="nb-btn nb-btn-sm nb-btn-dark">+ Ajouter</button>' +
      "</div>" +
      '<div id="member-pills-wrap" class="member-pills-wrap" style="margin-top:8px;"></div>' +
      "</div>" +
      '<button type="button" id="btn-join-submit" class="nb-btn nb-btn-blue" style="min-height:52px; font-size:1.05rem;">Valider mon équipe</button>' +
      "</div>" +
      "</div>";

    renderMemberPills();

    document.getElementById("btn-back-slots").addEventListener("click", function () {
      selectedSlot = null;
      editingLobbyProfile = false;
      formMembersList = [];
      render(true);
    });

    document.getElementById("btn-add-member").addEventListener("click", function () {
      if (!addSingleMemberFromInput(true)) {
        EVOX.toast("Tapez d'abord un nom de joueur.", true);
        var inp = document.getElementById("inp-member-single");
        if (inp) inp.focus();
      }
    });

    document.getElementById("inp-member-single").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        addSingleMemberFromInput(true);
      }
    });

    document.getElementById("btn-join-submit").addEventListener("click", submitJoinForm);
  }

  async function submitJoinForm() {
    var nameEl = document.getElementById("inp-team-name");
    var btn = document.getElementById("btn-join-submit");
    if (!nameEl) return;

    // Auto-include any pending name typed in the single input box before clicking Valider
    addSingleMemberFromInput(false);

    var name = nameEl.value.trim();
    var targetTeamId = selectedSlot || getSavedTeamId();

    if (!name) {
      EVOX.toast("Indiquez un nom d'équipe.", true);
      nameEl.focus();
      return;
    }
    if (!formMembersList.length) {
      EVOX.toast("Ajoutez au moins un nom de joueur.", true);
      var mInp = document.getElementById("inp-member-single");
      if (mInp) mInp.focus();
      return;
    }

    btn.disabled = true;
    try {
      var res = await EVOX.api("api/lobby/join", {
        method: "POST",
        body: {
          team_id: targetTeamId,
          name: name,
          members_list: formMembersList,
          client_token: getSavedToken(),
        },
      });
      saveCredentials(res.team_id, res.client_token);
      selectedSlot = null;
      editingLobbyProfile = false;
      formMembersList = [];
      EVOX.Audio.play("vote");
      EVOX.toast("Équipe connectée !");
      await pollState();
    } catch (err) {
      EVOX.toast(err.message, true);
      if (err.status === 409) {
        selectedSlot = null;
        await pollState();
      } else {
        btn.disabled = false;
      }
    }
  }

  function renderLobbyJoined() {
    var myTeam = state.my_team;
    if (editingLobbyProfile) {
      selectedSlot = myTeam.id;
      renderUnjoined();
      return;
    }

    els.main.innerHTML =
      '<div class="player-screen">' +
      '<div class="nb-card role-hero-card">' +
      '<span class="nb-badge nb-badge-blue">' +
      esc(myTeam.slot_label) +
      " · Connectée</span>" +
      '<h1 id="lobby-team-title" class="role-hero-title">' +
      esc(myTeam.display_name) +
      "</h1>" +
      '<p id="lobby-team-members" class="role-hero-sub">' +
      esc(myTeam.members) +
      "</p>" +
      '<div style="width:100%; padding-top:10px; border-top:2px solid var(--bg-subtle); display:flex; flex-direction:column; gap:10px;">' +
      '<p style="font-size:0.88rem; font-weight:700;">En attente du lancement par l\'animateur…</p>' +
      '<button type="button" id="btn-edit-lobby" class="nb-btn nb-btn-sm nb-btn-subtle" style="align-self:center;">Modifier nom / joueurs</button>' +
      "</div>" +
      "</div>" +
      "</div>";

    document.getElementById("btn-edit-lobby").addEventListener("click", function () {
      editingLobbyProfile = true;
      formMembersList = Array.isArray(myTeam.members_list) ? myTeam.members_list.slice() : [];
      render(true);
    });
  }

  function updateLobbyJoinedLive() {
    var myTeam = state.my_team;
    var tEl = document.getElementById("lobby-team-title");
    var mEl = document.getElementById("lobby-team-members");
    if (tEl && myTeam) tEl.textContent = myTeam.display_name;
    if (mEl && myTeam) mEl.textContent = myTeam.members;
  }

  // ------------------------------------------------------------------
  // TRANSITION / PAUSE
  // ------------------------------------------------------------------
  function renderTransition() {
    var tr = state.transition || { to_label: "Phase suivante", label: "Pause en cours" };
    els.main.innerHTML =
      '<div class="player-screen">' +
      '<div class="nb-card role-hero-card" style="gap:14px;">' +
      '<span class="nb-badge nb-badge-yellow">Pause · En attente</span>' +
      '<h1 class="role-hero-title">Transition en cours</h1>' +
      '<p class="role-hero-sub">' +
      esc(tr.label) +
      "</p>" +
      '<span class="nb-badge nb-badge-dark">À suivre : ' +
      esc(tr.to_label) +
      "</span>" +
      "</div>" +
      "</div>";
  }

  // ------------------------------------------------------------------
  // ICEBREAKER
  // ------------------------------------------------------------------
  function renderIcebreaker() {
    var ib = state.icebreaker || { code: "#1", my_vote: null };
    els.main.innerHTML =
      '<div class="player-screen">' +
      '<div style="text-align:center;">' +
      '<span class="nb-badge nb-badge-dark">Brise-glace · Échauffement</span>' +
      '<h1 style="font-size:2.05rem; margin-top:10px;">Affirmation ' +
      esc(ib.code) +
      "</h1>" +
      '<p style="color:var(--ink-muted); font-size:0.9rem; margin-top:4px;">Suivez la présentation puis votez :</p>' +
      "</div>" +
      '<div class="verdict-grid">' +
      '<button type="button" id="ib-btn-vrai" class="nb-btn nb-btn-blue verdict-btn">VRAI</button>' +
      '<button type="button" id="ib-btn-faux" class="nb-btn nb-btn-red verdict-btn">FAUX</button>' +
      "</div>" +
      '<p id="ib-vote-status" style="text-align:center; font-family:var(--font-display); font-weight:700; font-size:0.92rem; min-height:24px;"></p>' +
      "</div>";

    document.getElementById("ib-btn-vrai").addEventListener("click", function () {
      submitIcebreakerVote("vrai");
    });
    document.getElementById("ib-btn-faux").addEventListener("click", function () {
      submitIcebreakerVote("faux");
    });
    updateIcebreakerLive();
  }

  function updateIcebreakerLive() {
    var ib = (state && state.icebreaker) || {};
    var vBtn = document.getElementById("ib-btn-vrai");
    var fBtn = document.getElementById("ib-btn-faux");
    var st = document.getElementById("ib-vote-status");
    if (!vBtn || !fBtn || !st) return;

    var mv = ib.my_vote;
    vBtn.classList.toggle("is-selected", mv === "vrai");
    vBtn.classList.toggle("is-dimmed", mv === "faux");
    fBtn.classList.toggle("is-selected", mv === "faux");
    fBtn.classList.toggle("is-dimmed", mv === "vrai");

    if (mv === "vrai") {
      st.textContent = "Vote enregistré : VRAI (modifiable)";
    } else if (mv === "faux") {
      st.textContent = "Vote enregistré : FAUX (modifiable)";
    } else {
      st.textContent = "En attente de votre vote…";
    }
  }

  async function submitIcebreakerVote(choice) {
    try {
      await EVOX.api("api/icebreaker/vote", {
        method: "POST",
        body: {
          team_id: getSavedTeamId(),
          client_token: getSavedToken(),
          vote: choice,
        },
      });
      if (state && state.icebreaker) {
        state.icebreaker.my_vote = choice;
      }
      EVOX.Audio.play("vote");
      updateIcebreakerLive();
    } catch (err) {
      EVOX.toast(err.message, true);
    }
  }

  // ------------------------------------------------------------------
  // RED TEAM
  // ------------------------------------------------------------------
  function renderRedTeam() {
    var rt = state.red_team || { cards: [], true_info: null };
    var cards = rt.cards || [];
    var c0Done = cards[0] && cards[0].submission && cards[0].submission.submitted;
    var c1Done = cards[1] && cards[1].submission && cards[1].submission.submitted;

    var tabsHtml =
      '<div class="red-tabs">' +
      '<button type="button" class="red-tab ' +
      (activeRedTab === 0 ? "is-active" : "") +
      '" data-rtab="0"><span id="rt-dot-0" class="status-dot ' +
      (c0Done ? "is-done" : "") +
      '"></span>Intox #1</button>' +
      '<button type="button" class="red-tab ' +
      (activeRedTab === 1 ? "is-active" : "") +
      '" data-rtab="1"><span id="rt-dot-1" class="status-dot ' +
      (c1Done ? "is-done" : "") +
      '"></span>Intox #2</button>' +
      '<button type="button" class="red-tab is-true-tab ' +
      (activeRedTab === 2 ? "is-active" : "") +
      '" data-rtab="2">Vraie Info</button>' +
      "</div>";

    var bodyHtml = "";
    if (activeRedTab === 2) {
      var ti = rt.true_info || { title: "", body: "", source: "" };
      bodyHtml =
        '<div class="red-scroll-zone">' +
        '<div class="nb-card" style="padding:16px; display:flex; flex-direction:column; gap:12px;">' +
        '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<span class="nb-badge nb-badge-blue">Votre Vraie Info attribuée</span>' +
        '<span class="nb-badge nb-badge-subtle">Défense 30 s</span>' +
        "</div>" +
        '<p style="font-size:0.86rem; color:var(--ink-muted);">Cette info réelle sera mélangée aux intox en Phase Blue Team. Préparez-vous à la défendre à l\'oral pendant 30 s !</p>' +
        '<div style="padding:12px; background:var(--blue-soft); border:var(--border); border-radius:var(--radius); display:flex; flex-direction:column; gap:8px;">' +
        '<h2 style="font-size:1.06rem;">' +
        esc(ti.title) +
        "</h2>" +
        '<p style="font-size:0.9rem;">' +
        esc(ti.body) +
        "</p>" +
        '<p style="font-family:var(--font-mono); font-size:0.78rem; color:var(--ink-muted);">Source : ' +
        esc(ti.source) +
        "</p>" +
        "</div>" +
        "</div>" +
        "</div>";
    } else {
      var card = cards[activeRedTab];
      if (!card) {
        bodyHtml = '<p style="text-align:center;">Chargement de vos cartes…</p>';
      } else {
        var draft = getDraft(card.card_number, card.submission);
        var isSub = card.submission && card.submission.submitted;
        var rawFacts = Array.isArray(card.raw_facts) ? card.raw_facts : [];
        var factsHtml = rawFacts.length
          ? '<details class="red-facts-details">' +
            "<summary>Chiffres réels à détourner</summary>" +
            '<ul class="red-facts-list">' +
            rawFacts
              .map(function (fact) {
                return "<li>" + esc(fact) + "</li>";
              })
              .join("") +
            "</ul>" +
            "</details>"
          : "";
        bodyHtml =
          '<div class="red-scroll-zone">' +
          '<div class="nb-card red-mission-card">' +
          '<div class="red-mission-header">' +
          '<span class="nb-badge nb-badge-red">Carte #' +
          card.card_number +
          "</span>" +
          '<span id="rt-card-badge" class="nb-badge ' +
          (isSub ? "nb-badge-dark" : "nb-badge-subtle") +
          '">' +
          (isSub ? "Post envoyé ✓" : "À rédiger") +
          "</span>" +
          "</div>" +
          '<h2 style="font-size:1rem;">' +
          esc(card.theme) +
          "</h2>" +
          '<div class="red-constraint"><strong>1.</strong> ' +
          esc(card.constraint_1) +
          "</div>" +
          '<div class="red-constraint"><strong>2.</strong> ' +
          esc(card.constraint_2) +
          "</div>" +
          factsHtml +
          '<details class="red-hint-details">' +
          "<summary>Voir la piste d'amorce</summary>" +
          "<p>" +
          esc(card.hint) +
          "</p>" +
          "</details>" +
          "</div>" +
          '<div class="nb-card red-form-card">' +
          "<div>" +
          '<label class="nb-label" for="red-inp-title">Titre accrocheur</label>' +
          '<input id="red-inp-title" class="nb-input" type="text" maxlength="160" placeholder="Titre du post..." value="' +
          esc(draft.title) +
          '">' +
          "</div>" +
          "<div>" +
          '<label class="nb-label" for="red-inp-body">Texte court (3–4 lignes)</label>' +
          '<textarea id="red-inp-body" class="nb-textarea" rows="4" maxlength="650" placeholder="Rédigez votre brève crédible...">' +
          esc(draft.body) +
          "</textarea>" +
          "</div>" +
          "<div>" +
          '<label class="nb-label" for="red-inp-source">Source affichée</label>' +
          '<input id="red-inp-source" class="nb-input" type="text" maxlength="140" placeholder="Ex : Rapport annuel..." value="' +
          esc(draft.source) +
          '">' +
          "</div>" +
          '<button type="button" id="btn-red-submit" class="nb-btn nb-btn-red" style="min-height:50px;">' +
          (isSub ? "Mettre à jour ce post" : "Envoyer l'intox #" + (activeRedTab + 1)) +
          "</button>" +
          "</div>" +
          "</div>";
      }
    }

    els.main.innerHTML =
      '<div class="player-screen player-screen-top" style="gap:10px;">' +
      tabsHtml +
      bodyHtml +
      "</div>";

    els.main.querySelectorAll("[data-rtab]").forEach(function (tabBtn) {
      tabBtn.addEventListener("click", function () {
        persistCurrentRedInputs();
        activeRedTab = parseInt(tabBtn.getAttribute("data-rtab"), 10);
        render(true);
      });
    });

    var currentCard = cards[activeRedTab];
    if (currentCard && activeRedTab !== 2) {
      ["red-inp-title", "red-inp-body", "red-inp-source"].forEach(function (id) {
        var inputEl = document.getElementById(id);
        if (inputEl) {
          inputEl.addEventListener("input", persistCurrentRedInputs);
        }
      });
      var subBtn = document.getElementById("btn-red-submit");
      if (subBtn) {
        subBtn.addEventListener("click", function () {
          submitRedPost(currentCard.card_number);
        });
      }
    }
  }

  function persistCurrentRedInputs() {
    if (!state || !state.red_team || activeRedTab === 2) return;
    var card = (state.red_team.cards || [])[activeRedTab];
    if (!card) return;
    var t = document.getElementById("red-inp-title");
    var b = document.getElementById("red-inp-body");
    var s = document.getElementById("red-inp-source");
    if (!t || !b || !s) return;
    saveDraft(card.card_number, {
      title: t.value,
      body: b.value,
      source: s.value,
    });
  }

  function updateRedTeamLive() {
    if (!state || !state.red_team) return;
    var cards = state.red_team.cards || [];
    cards.forEach(function (c, idx) {
      var dot = document.getElementById("rt-dot-" + idx);
      if (dot) {
        dot.classList.toggle("is-done", Boolean(c.submission && c.submission.submitted));
      }
    });
  }

  async function submitRedPost(cardNumber) {
    var t = document.getElementById("red-inp-title");
    var b = document.getElementById("red-inp-body");
    var s = document.getElementById("red-inp-source");
    var btn = document.getElementById("btn-red-submit");
    if (!t || !b || !s || !btn) return;

    var title = t.value.trim();
    var body = b.value.trim();
    var source = s.value.trim();

    if (!title || !body || !source) {
      EVOX.toast("Remplissez le titre, le texte et la source.", true);
      return;
    }

    btn.disabled = true;
    try {
      await EVOX.api("api/red/submit", {
        method: "POST",
        body: {
          team_id: getSavedTeamId(),
          client_token: getSavedToken(),
          card_number: cardNumber,
          title: title,
          body: body,
          source: source,
        },
      });
      saveDraft(cardNumber, { title: title, body: body, source: source });
      EVOX.Audio.play("vote");
      EVOX.toast("Post enregistré !");
      var badge = document.getElementById("rt-card-badge");
      if (badge) {
        badge.textContent = "Post envoyé ✓";
        badge.className = "nb-badge nb-badge-dark";
      }
      btn.textContent = "Mettre à jour ce post";
      await pollState();
    } catch (err) {
      EVOX.toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------
  // BLUE TEAM
  // ------------------------------------------------------------------
  function renderBlueTeam() {
    var bt = state.blue_team;
    if (!bt || !bt.post) {
      els.main.innerHTML =
        '<div class="player-screen"><div class="nb-card role-hero-card">' +
        '<span class="nb-badge nb-badge-subtle">Phase Blue Team</span>' +
        '<h2 class="role-hero-title">Aucun passage disponible</h2>' +
        '<p class="role-hero-sub">En attente de l\'animateur…</p>' +
        "</div></div>";
      return;
    }

    var passLabel = "Passage " + (bt.post_index + 1) + " / " + bt.total_posts;
    var myId = getSavedTeamId();

    if (bt.subphase === "VOTING") {
      if (bt.is_my_post) {
        els.main.innerHTML =
          '<div class="player-screen">' +
          '<div class="nb-card nb-card-blue role-hero-card">' +
          EVOX.logoHTML("white") +
          '<span class="nb-badge nb-badge-dark">' +
          passLabel +
          "</span>" +
          '<h1 class="role-hero-title">C\'est votre info — préparez votre défense de 30 s</h1>' +
          '<p class="role-hero-sub">« ' +
          esc(bt.post.title) +
          " »</p>" +
          "</div>" +
          "</div>";
        return;
      }

      pendingBlueFauxOpen = Boolean(bt.my_vote && bt.my_vote.verdict === "faux");
      var mechsHtml = (bt.mechanisms || [])
        .map(function (m) {
          return (
            '<button type="button" class="nb-btn mech-option" data-mech="' +
            esc(m.id) +
            '">' +
            esc(m.label) +
            "</button>"
          );
        })
        .join("");

      els.main.innerHTML =
        '<div class="player-screen" style="gap:12px;">' +
        '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<span class="nb-badge nb-badge-dark">' +
        passLabel +
        "</span>" +
        '<span id="bt-vote-pill" class="nb-badge nb-badge-subtle">À voter</span>' +
        "</div>" +
        '<div class="verdict-grid">' +
        '<button type="button" id="bt-btn-vrai" class="nb-btn nb-btn-blue verdict-btn" style="min-height:74px; font-size:1.3rem;">VRAI</button>' +
        '<button type="button" id="bt-btn-faux" class="nb-btn nb-btn-red verdict-btn" style="min-height:74px; font-size:1.3rem;">FAUX</button>' +
        "</div>" +
        '<div id="bt-mech-wrap" class="mech-picker hidden">' +
        '<span class="nb-label" style="margin-bottom:2px;">Quel mécanisme principal ?</span>' +
        mechsHtml +
        "</div>" +
        "</div>";

      document.getElementById("bt-btn-vrai").addEventListener("click", function () {
        pendingBlueFauxOpen = false;
        submitBlueVote("vrai", null);
      });

      document.getElementById("bt-btn-faux").addEventListener("click", function () {
        pendingBlueFauxOpen = true;
        updateBlueVotingLive();
      });

      els.main.querySelectorAll("[data-mech]").forEach(function (mBtn) {
        mBtn.addEventListener("click", function () {
          submitBlueVote("faux", mBtn.getAttribute("data-mech"));
        });
      });

      updateBlueVotingLive();
      return;
    }

    if (bt.subphase === "DEFENSE") {
      if (myId === bt.author_team_id) {
        els.main.innerHTML =
          '<div class="player-screen"><div class="nb-card nb-card-blue role-hero-card">' +
          EVOX.logoHTML("white") +
          '<span class="nb-badge nb-badge-dark">' +
          passLabel +
          " · Défense 30 s</span>" +
          '<h1 class="role-hero-title">À VOUS DE DÉFENDRE !</h1>' +
          '<p class="role-hero-sub">Convainquez la salle que cette info tient debout (30 s).</p>' +
          "</div></div>";
      } else if (myId === bt.rebuttal_team_id) {
        els.main.innerHTML =
          '<div class="player-screen"><div class="nb-card nb-card-red role-hero-card">' +
          EVOX.logoHTML("white") +
          '<span class="nb-badge nb-badge-dark">' +
          passLabel +
          " · Contre-attaque</span>" +
          '<h1 class="role-hero-title">PRÉPAREZ VOTRE RÉFUTATION</h1>' +
          '<p class="role-hero-sub">Vous prenez la parole juste après ' +
          esc(bt.author_team_name) +
          " (45 s).</p>" +
          "</div></div>";
      } else {
        els.main.innerHTML =
          '<div class="player-screen"><div class="nb-card role-hero-card">' +
          '<span class="nb-badge nb-badge-subtle">' +
          passLabel +
          " · Votes verrouillés</span>" +
          '<h2 class="role-hero-title">Défense en cours</h2>' +
          '<p class="role-hero-sub"><strong>' +
          esc(bt.author_team_name) +
          "</strong> défend son info face à <strong>" +
          esc(bt.rebuttal_team_name) +
          "</strong>.</p>" +
          "</div></div>";
      }
      return;
    }

    if (bt.subphase === "REBUTTAL") {
      if (myId === bt.rebuttal_team_id) {
        els.main.innerHTML =
          '<div class="player-screen"><div class="nb-card nb-card-red role-hero-card">' +
          EVOX.logoHTML("white") +
          '<span class="nb-badge nb-badge-dark">' +
          passLabel +
          " · Contre-attaque 45 s</span>" +
          '<h1 class="role-hero-title">À VOUS D\'ATTAQUER !</h1>' +
          '<p class="role-hero-sub">Démontez la mécanique ou testez la solidité des preuves (45 s).</p>' +
          "</div></div>";
      } else {
        els.main.innerHTML =
          '<div class="player-screen"><div class="nb-card role-hero-card">' +
          '<span class="nb-badge nb-badge-red">' +
          passLabel +
          " · Contre-attaque</span>" +
          '<h2 class="role-hero-title">' +
          esc(bt.rebuttal_team_name) +
          " à la parole</h2>" +
          '<p class="role-hero-sub">Réfutation de 45 s face à ' +
          esc(bt.author_team_name) +
          ".</p>" +
          "</div></div>";
      }
      return;
    }

    els.main.innerHTML =
      '<div class="player-screen"><div class="nb-card role-hero-card">' +
      '<span class="nb-badge nb-badge-dark">' +
      passLabel +
      " terminé</span>" +
      '<h2 class="role-hero-title">Passage suivant imminent</h2>' +
      '<p class="role-hero-sub">Le verdict Vrai / Faux reste secret jusqu\'au Grand Reveal !</p>' +
      "</div></div>";
  }

  function updateBlueVotingLive() {
    var bt = state && state.blue_team;
    if (!bt || bt.subphase !== "VOTING" || bt.is_my_post) return;

    var vBtn = document.getElementById("bt-btn-vrai");
    var fBtn = document.getElementById("bt-btn-faux");
    var mWrap = document.getElementById("bt-mech-wrap");
    var pill = document.getElementById("bt-vote-pill");
    if (!vBtn || !fBtn || !mWrap || !pill) return;

    var mv = bt.my_vote;
    var showFauxPanel = pendingBlueFauxOpen || (mv && mv.verdict === "faux");

    vBtn.classList.toggle("is-selected", Boolean(mv && mv.verdict === "vrai" && !pendingBlueFauxOpen));
    fBtn.classList.toggle("is-selected", Boolean(showFauxPanel));
    mWrap.classList.toggle("hidden", !showFauxPanel);

    els.main.querySelectorAll("[data-mech]").forEach(function (btn) {
      var mId = btn.getAttribute("data-mech");
      btn.classList.toggle(
        "is-selected",
        Boolean(mv && mv.verdict === "faux" && mv.mechanism_id === mId)
      );
    });

    if (mv && mv.verdict === "vrai" && !pendingBlueFauxOpen) {
      pill.textContent = "Vote enregistré : VRAI ✓";
      pill.className = "nb-badge nb-badge-blue";
    } else if (mv && mv.verdict === "faux") {
      pill.textContent = "Vote enregistré : FAUX ✓";
      pill.className = "nb-badge nb-badge-red";
    } else if (pendingBlueFauxOpen) {
      pill.textContent = "Choisissez un mécanisme…";
      pill.className = "nb-badge nb-badge-yellow";
    } else {
      pill.textContent = "À voter";
      pill.className = "nb-badge nb-badge-subtle";
    }
  }

  async function submitBlueVote(verdict, mechanismId) {
    try {
      await EVOX.api("api/blue/vote", {
        method: "POST",
        body: {
          team_id: getSavedTeamId(),
          client_token: getSavedToken(),
          verdict: verdict,
          mechanism_id: mechanismId,
        },
      });
      if (state && state.blue_team) {
        state.blue_team.my_vote = {
          verdict: verdict,
          mechanism_id: mechanismId,
        };
      }
      EVOX.Audio.play("vote");
      EVOX.toast("Vote enregistré !");
      updateBlueVotingLive();
    } catch (err) {
      EVOX.toast(err.message, true);
    }
  }

  // ------------------------------------------------------------------
  // GRAND REVEAL
  // ------------------------------------------------------------------
  function renderGrandReveal() {
    var rev = state.reveal || { step: 1 };
    if (rev.step < 3 || !rev.my_standing) {
      var stepTitle =
        rev.step === 1
          ? "Révélation des Vraies Infos"
          : "Top 3 des meilleures Intox";
      els.main.innerHTML =
        '<div class="player-screen"><div class="nb-card nb-card-dark role-hero-card">' +
        EVOX.logoHTML("white") +
        '<span class="nb-badge nb-badge-yellow">Grand Reveal · Étape ' +
        rev.step +
        "/3</span>" +
        '<h1 class="role-hero-title">' +
        esc(stepTitle) +
        "</h1>" +
        '<p class="role-hero-sub">Regardez l\'écran principal pour découvrir les verdicts !</p>' +
        "</div></div>";
      return;
    }

    var ms = rev.my_standing;
    var dist = rev.distinctions || {};
    var badges = [];
    if (dist.best_bluff && dist.best_bluff.team_id === ms.team_id) {
      badges.push('<span class="nb-badge nb-badge-red">Meilleur bluff Red Team</span>');
    }
    if (dist.best_rebuttal && dist.best_rebuttal.team_id === ms.team_id) {
      badges.push('<span class="nb-badge nb-badge-blue">Meilleure réfutation Blue Team</span>');
    }

    els.main.innerHTML =
      '<div class="player-screen">' +
      '<div class="nb-card role-hero-card" style="gap:14px;">' +
      '<span class="nb-badge ' +
      (ms.rank === 1 ? "nb-badge-yellow" : "nb-badge-dark") +
      '">Classement Final</span>' +
      '<div class="player-rank-num">#' +
      ms.rank +
      "</div>" +
      '<h2 style="font-size:1.3rem;">' +
      esc(ms.display_name) +
      " · " +
      ms.total_pts +
      " pts</h2>" +
      (badges.length
        ? '<div style="display:flex; flex-wrap:wrap; justify-content:center; gap:6px;">' +
          badges.join("") +
          "</div>"
        : "") +
      '<div class="player-score-grid">' +
      '<div class="player-score-cell"><div class="player-score-val">' +
      ms.blue_pts +
      '</div><div class="player-score-lbl">Blue Team</div></div>' +
      '<div class="player-score-cell"><div class="player-score-val">' +
      ms.red_pts +
      '</div><div class="player-score-lbl">Red Team</div></div>' +
      '<div class="player-score-cell"><div class="player-score-val">' +
      ms.oral_pts +
      '</div><div class="player-score-lbl">Bonus Oral</div></div>' +
      "</div>" +
      "</div>" +
      "</div>";
  }

  // ------------------------------------------------------------------
  // Main Render & Poll Loop
  // ------------------------------------------------------------------
  function render(forceRebuild) {
    if (!state) return;

    var savedId = getSavedTeamId();
    if (
      savedId &&
      state.my_team &&
      (!state.my_team.joined || !state.my_team.token_valid)
    ) {
      clearCredentials();
      state.my_team = null;
      selectedSlot = null;
      editingLobbyProfile = false;
      formMembersList = [];
    }

    // If currently filling a join form for a slot that was just claimed by another device, bounce back cleanly!
    if (selectedSlot && !editingLobbyProfile) {
      var liveSlot = (state.teams || []).find(function (t) {
        return t.id === selectedSlot;
      });
      if (liveSlot && liveSlot.joined && !liveSlot.owns_slot && !liveSlot.device_free) {
        selectedSlot = null;
        formMembersList = [];
        EVOX.toast("Ce créneau vient d'être pris par un autre téléphone.", true);
        forceRebuild = true;
      }
    }

    updateHeader();

    var nextKey = computeScreenKey(state);
    if (!forceRebuild && nextKey === currentScreenKey) {
      if (nextKey === "UNJOINED:grid") updateUnjoinedGridLive();
      else if (nextKey === "LOBBY:joined") updateLobbyJoinedLive();
      else if (nextKey.indexOf("ICEBREAKER:") === 0) updateIcebreakerLive();
      else if (nextKey.indexOf("RED_TEAM:") === 0) updateRedTeamLive();
      else if (nextKey.indexOf(":VOTING:") !== -1) updateBlueVotingLive();
      return;
    }

    currentScreenKey = nextKey;
    var myTeam = state.my_team;
    var isJoined = Boolean(myTeam && myTeam.joined && myTeam.token_valid);

    if (!isJoined) {
      renderUnjoined();
    } else if (state.phase === "LOBBY") {
      renderLobbyJoined();
    } else if (state.phase === "TRANSITION") {
      renderTransition();
    } else if (state.phase === "ICEBREAKER") {
      renderIcebreaker();
    } else if (state.phase === "RED_TEAM") {
      renderRedTeam();
    } else if (state.phase === "BLUE_TEAM") {
      renderBlueTeam();
    } else if (state.phase === "GRAND_REVEAL") {
      renderGrandReveal();
    }
  }

  async function pollState() {
    if (pollBusy) return;
    pollBusy = true;
    try {
      var tid = getSavedTeamId();
      var qs = "api/state?role=player" + (tid ? "&team_id=" + tid : "");
      var data = await EVOX.api(qs, {
        headers: { "X-Team-Token": getSavedToken() },
      });
      state = data;
      EVOX.Timer.sync(data.server_now_ts, data.timer);

      var soundKey =
        data.phase +
        ":" +
        (data.icebreaker ? data.icebreaker.index : "") +
        ":" +
        (data.blue_team ? data.blue_team.post_index + "_" + data.blue_team.subphase : "") +
        ":" +
        (data.reveal ? data.reveal.step : "");

      if (lastSoundPhaseKey !== null && lastSoundPhaseKey !== soundKey) {
        if (data.phase === "GRAND_REVEAL") {
          EVOX.Audio.play("reveal");
        } else {
          EVOX.Audio.play("phase");
        }
      }
      lastSoundPhaseKey = soundKey;

      render(false);
    } catch (_err) {
      // Calm retry on transient mobile network hiccup
    } finally {
      pollBusy = false;
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    els.logoSlot = document.getElementById("player-logo");
    els.teamPill = document.getElementById("player-team-pill");
    els.timerPill = document.getElementById("player-timer-pill");
    els.audioBtn = document.getElementById("player-audio-btn");
    els.main = document.getElementById("player-main");

    if (els.logoSlot) {
      els.logoSlot.innerHTML = EVOX.logoHTML("black");
    }

    EVOX.Audio.init();
    EVOX.Audio.bindToggle(els.audioBtn);
    EVOX.Timer.onExpire = function () {
      EVOX.Audio.play("timer_end");
    };

    setInterval(refreshTimerUI, 200);
    pollState();
    setInterval(pollState, 1500);
  });
})();
