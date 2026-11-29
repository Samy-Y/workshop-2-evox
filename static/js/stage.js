(function () {
  "use strict";

  var EVOX = window.EVOX;
  var esc = EVOX.esc;

  var state = null;
  var currentRenderSignature = "";
  var lastSoundKey = null;
  var pollBusy = false;

  var els = {};

  function getPlayerRootUrl() {
    try {
      var path = window.location.pathname.replace(/\/stage\/?$/, "/");
      return window.location.origin + path;
    } catch (_e) {
      return window.location.href;
    }
  }

  function buildQrSvg(urlText) {
    if (typeof window.qrcode === "function") {
      try {
        var qr = window.qrcode(0, "M");
        qr.addData(urlText);
        qr.make();
        return qr.createSvgTag({ scalable: true, margin: 1 });
      } catch (_e) {
        // fallback below
      }
    }
    return (
      '<div style="padding:12px; font-family:var(--font-mono); font-weight:700; font-size:0.86rem; word-break:break-all;">' +
      esc(urlText) +
      "</div>"
    );
  }

  function renderMembersChips(teamObj) {
    var list = Array.isArray(teamObj.members_list) ? teamObj.members_list : [];
    if (!list.length && teamObj.members) {
      list = String(teamObj.members).split("•").map(function (s) {
        return s.trim();
      }).filter(Boolean);
    }
    if (!list.length) return '<span style="color:var(--ink-muted);">Aucun joueur renseigné</span>';
    return list
      .map(function (name) {
        return '<span class="stage-member-name">' + esc(name) + "</span>";
      })
      .join('<span class="stage-member-sep" aria-hidden="true">•</span>');
  }

  function phaseLabel(s) {
    if (s.phase === "LOBBY") return "CONNEXION DES ÉQUIPES";
    if (s.phase === "TRANSITION") return "PAUSE · TRANSITION";
    if (s.phase === "ICEBREAKER") {
      return "BRISE-GLACE · AFFIRMATION " + ((s.icebreaker && s.icebreaker.code) || "#1");
    }
    if (s.phase === "RED_TEAM") return "PHASE RED TEAM · CRÉATION D'INTOX";
    if (s.phase === "BLUE_TEAM") {
      var bt = s.blue_team || {};
      if (!bt.total_posts) return "PHASE BLUE TEAM";
      var subMap = {
        VOTING: "VOTE BLUE TEAM",
        DEFENSE: "DÉFENSE ORALE (30 S)",
        REBUTTAL: "CONTRE-ATTAQUE (45 S)",
        SCORING: "ARBITRAGE JURY",
      };
      return (
        "PASSAGE " +
        ((bt.post_index || 0) + 1) +
        " / " +
        bt.total_posts +
        " · " +
        (subMap[bt.subphase] || bt.subphase)
      );
    }
    if (s.phase === "GRAND_REVEAL") {
      var step = (s.reveal && s.reveal.step) || 1;
      var stepMap = {
        1: "ÉTAPE 1/3 · LES VRAIES INFOS",
        2: "ÉTAPE 2/3 · PALMARÈS DES INTOX",
        3: "ÉTAPE 3/3 · PODIUM FINAL",
      };
      return "GRAND REVEAL · " + (stepMap[step] || "");
    }
    return s.phase;
  }

  function updateHeader() {
    if (!state) return;
    els.phaseBadge.textContent = phaseLabel(state);
    els.phaseBadge.className =
      "nb-badge stage-phase-badge " +
      (state.phase === "RED_TEAM"
        ? "nb-badge-red"
        : state.phase === "BLUE_TEAM"
        ? "nb-badge-blue"
        : state.phase === "GRAND_REVEAL" || state.phase === "TRANSITION"
        ? "nb-badge-yellow"
        : "nb-badge-dark");

    var hasActiveTimer =
      state.phase === "RED_TEAM" ||
      (state.phase === "BLUE_TEAM" && state.blue_team && state.blue_team.total_posts > 0) ||
      (state.timer && (state.timer.running || state.timer.remaining_sec > 0));

    if (hasActiveTimer) {
      els.timerBox.classList.remove("hidden");
      refreshTimerUI();
    } else {
      els.timerBox.classList.add("hidden");
    }
  }

  function refreshTimerUI() {
    if (!els.timerBox || els.timerBox.classList.contains("hidden")) return;
    var rem = EVOX.Timer.getRemaining();
    els.timerBox.textContent = EVOX.Timer.formatMMSS(rem);
    els.timerBox.classList.toggle("is-urgent", EVOX.Timer.running && rem > 0 && rem <= 10);
  }

  // ------------------------------------------------------------------
  // Stage Views
  // ------------------------------------------------------------------
  function renderLobby() {
    var ws = state.workshop || {};
    var shortUrl = ws.short_url || "txt.ma/workshop-2-evox";
    var liveUrl = getPlayerRootUrl();

    var teamsHtml = (state.teams || [])
      .map(function (t) {
        if (t.joined) {
          return (
            '<div class="nb-card stage-team-slot">' +
            '<div style="display:flex; justify-content:space-between; align-items:center;">' +
            '<span class="nb-badge nb-badge-blue">' +
            esc(t.slot_label) +
            "</span>" +
            '<span class="nb-badge nb-badge-dark">Connectée ✓</span>' +
            "</div>" +
            '<div class="stage-team-name">' +
            esc(t.display_name) +
            "</div>" +
            '<div class="stage-team-members">' +
            renderMembersChips(t) +
            "</div>" +
            "</div>"
          );
        }
        return (
          '<div class="nb-card stage-team-slot is-waiting">' +
          '<span class="nb-badge nb-badge-subtle">' +
          esc(t.slot_label) +
          "</span>" +
          '<div class="stage-team-name" style="color:var(--ink-muted);">En attente…</div>' +
          '<div class="stage-team-members">1 représentant connecté par équipe</div>' +
          "</div>"
        );
      })
      .join("");

    els.canvas.innerHTML =
      '<div class="stage-lobby-grid">' +
      '<div class="nb-card stage-qr-panel">' +
      '<span class="nb-badge nb-badge-red">Atelier Interactif · ' +
      esc(ws.edition || "Nov. 2026") +
      "</span>" +
      '<h1 style="font-size:clamp(1.45rem, 2.2vw, 2.1rem);">Mode d\'emploi des Fake News</h1>' +
      '<div class="stage-qr-box">' +
      buildQrSvg(liveUrl) +
      "</div>" +
      '<div class="stage-short-url">' +
      esc(shortUrl) +
      "</div>" +
      '<p style="font-size:0.95rem; color:var(--ink-muted);">Scannez ou ouvrez le lien (1 téléphone par équipe)</p>' +
      "</div>" +
      '<div class="stage-teams-grid">' +
      teamsHtml +
      "</div>" +
      "</div>";
  }

  function renderTransition() {
    var tr = state.transition || { to_label: "Phase suivante", label: "Atelier en pause" };
    els.canvas.innerHTML =
      '<div class="nb-card stage-centered-box stage-standby-card">' +
      '<div class="stage-wait-indicator"><span class="stage-wait-dot"></span><span>EN ATTENTE · TRANSITION</span></div>' +
      '<h1 style="font-size:clamp(2.1rem, 3.8vw, 3.3rem);">' +
      esc(tr.label) +
      "</h1>" +
      '<span class="nb-badge nb-badge-dark" style="font-size:1.05rem; padding:8px 20px;">Prochaine étape : ' +
      esc(tr.to_label) +
      "</span>" +
      "</div>";
  }

  function renderIcebreaker() {
    var ib = state.icebreaker || { code: "#1" };
    els.canvas.innerHTML =
      '<div class="nb-card stage-centered-box stage-standby-card">' +
      '<span class="nb-badge nb-badge-blue" style="font-size:0.98rem; padding:7px 18px;">Brise-glace · Échauffement</span>' +
      '<h1 style="font-size:clamp(2.2rem, 4vw, 3.5rem);">Affirmation ' +
      esc(ib.code) +
      "</h1>" +
      '<p style="font-size:1.25rem; color:var(--ink-muted); max-width:740px;">Observez l\'affirmation présentée à l\'écran puis votez <strong>VRAI</strong> ou <strong>FAUX</strong> depuis votre équipe.</p>' +
      '<span class="nb-badge nb-badge-subtle" style="font-size:0.95rem; padding:7px 16px;">Les votes restent confidentiels pendant l\'échauffement</span>' +
      "</div>";
  }

  function renderRedTeam() {
    var rt = state.red_team || { submitted_count: 0, total_expected: 8, per_team_submitted: {} };
    var activeTeams = (state.teams || []).filter(function (t) {
      return t.joined || (rt.per_team_submitted && rt.per_team_submitted[String(t.id)] > 0);
    });
    if (!activeTeams.length) activeTeams = state.teams || [];

    var expectedTotal = Math.max(2, activeTeams.length * 2);
    var pct = Math.min(100, Math.round(((rt.submitted_count || 0) / expectedTotal) * 100));

    var teamBadges = activeTeams
      .map(function (t) {
        var c = (rt.per_team_submitted && rt.per_team_submitted[String(t.id)]) || 0;
        return (
          '<span class="nb-badge ' +
          (c === 2 ? "nb-badge-dark" : "nb-badge-subtle") +
          '" style="font-size:1rem; padding:8px 16px;">' +
          esc(t.display_name) +
          " : " +
          c +
          " / 2 posts</span>"
        );
      })
      .join("");

    els.canvas.innerHTML =
      '<div class="nb-card stage-centered-box">' +
      '<span class="nb-badge nb-badge-red" style="font-size:0.95rem; padding:6px 16px;">Phase Red Team · Cellule de fabrication</span>' +
      '<h1 style="font-size:clamp(2rem, 3.6vw, 3.2rem);">Rédigez vos 2 intox sur mobile</h1>' +
      '<p style="font-size:1.2rem; color:var(--ink-muted); max-width:720px;">Consultez également votre Vraie Info attribuée pour préparer votre défense orale de 30 secondes.</p>' +
      '<div class="stage-progress-track"><div class="stage-progress-fill" style="width:' +
      pct +
      '%;"></div></div>' +
      '<div style="font-family:var(--font-display); font-weight:800; font-size:1.6rem;">' +
      rt.submitted_count +
      " / " +
      expectedTotal +
      " posts reçus</div>" +
      '<div class="stage-vote-pills">' +
      teamBadges +
      "</div>" +
      "</div>";
  }

  function renderBlueTeam() {
    var bt = state.blue_team || {};
    var post = bt.post;
    if (!post) {
      els.canvas.innerHTML =
        '<div class="nb-card stage-centered-box">' +
        '<span class="nb-badge nb-badge-blue">Phase Blue Team</span>' +
        "<h1>Aucun post soumis pour cette phase</h1>" +
        '<p style="font-size:1.15rem; color:var(--ink-muted);">La manche démarre dans un instant…</p>' +
        "</div>";
      return;
    }

    var passNum = (bt.post_index || 0) + 1;
    var totalNum = bt.total_posts || 1;

    if (bt.subphase === "SCORING") {
      els.canvas.innerHTML =
        '<div class="nb-card stage-centered-box">' +
        '<span class="nb-badge nb-badge-dark" style="font-size:1rem; padding:7px 18px;">Passage ' +
        passNum +
        " / " +
        totalNum +
        " terminé</span>" +
        '<h1 style="font-size:clamp(2rem, 3.4vw, 3rem);">Délibération du jury en cours</h1>' +
        '<p style="font-size:1.25rem; color:var(--ink-muted); max-width:700px;">Duel entre <strong>' +
        esc(post.author_team_name) +
        "</strong> (Défense) et <strong>" +
        esc(post.rebuttal_team_name) +
        "</strong> (Contre-attaque).<br>Le verdict réel sera dévoilé lors du Grand Reveal !</p>" +
        "</div>";
      return;
    }

    var duelHeaderHtml = "";
    if (bt.subphase === "DEFENSE" || bt.subphase === "REBUTTAL") {
      var defActive = bt.subphase === "DEFENSE";
      var rebActive = bt.subphase === "REBUTTAL";
      duelHeaderHtml =
        '<div class="stage-duel-strip">' +
        '<div class="nb-card stage-duel-card ' +
        (defActive ? "is-speaking-blue" : "is-idle") +
        '">' +
        "<div>" +
        '<div style="font-family:var(--font-display); font-size:0.82rem; font-weight:700; text-transform:uppercase; opacity:0.9;">Défense (Porteur)</div>' +
        '<div style="font-family:var(--font-display); font-size:clamp(1.15rem, 1.7vw, 1.6rem); font-weight:800;">' +
        esc(post.author_team_name) +
        "</div>" +
        "</div>" +
        (defActive
          ? '<span class="nb-badge nb-badge-yellow">À la parole · 30 s</span>'
          : '<span class="nb-badge nb-badge-subtle">Terminé</span>') +
        "</div>" +
        '<div class="stage-vs-pill">VS</div>' +
        '<div class="nb-card stage-duel-card ' +
        (rebActive ? "is-speaking-red" : "is-idle") +
        '">' +
        "<div>" +
        '<div style="font-family:var(--font-display); font-size:0.82rem; font-weight:700; text-transform:uppercase; opacity:0.9;">Contre-attaque</div>' +
        '<div style="font-family:var(--font-display); font-size:clamp(1.15rem, 1.7vw, 1.6rem); font-weight:800;">' +
        esc(post.rebuttal_team_name) +
        "</div>" +
        "</div>" +
        (rebActive
          ? '<span class="nb-badge nb-badge-yellow">À la parole · 45 s</span>'
          : '<span class="nb-badge nb-badge-subtle">En attente</span>') +
        "</div>" +
        "</div>";
    }

    var footerRightHtml =
      bt.subphase === "VOTING"
        ? '<span class="nb-badge ' +
          (post.expected_votes > 0 && post.votes_count >= post.expected_votes
            ? "nb-badge-blue"
            : "nb-badge-dark") +
          '" style="font-size:0.98rem; padding:7px 16px;">Votes reçus : ' +
          post.votes_count +
          " / " +
          post.expected_votes +
          "</span>"
        : '<span class="nb-badge nb-badge-subtle" style="font-size:0.92rem; padding:6px 14px;">Votes verrouillés</span>';

    els.canvas.innerHTML =
      '<div class="stage-blue-layout">' +
      duelHeaderHtml +
      '<article class="nb-card stage-post-card">' +
      '<div style="display:flex; justify-content:space-between; align-items:center;">' +
      '<span class="nb-badge nb-badge-dark" style="font-size:0.9rem; padding:5px 14px;">Dépêche #' +
      passNum +
      " sur " +
      totalNum +
      "</span>" +
      (bt.subphase === "VOTING"
        ? '<span class="nb-badge nb-badge-blue" style="font-size:0.88rem;">Auteur anonyme · Vrai ou Faux ?</span>'
        : "") +
      "</div>" +
      '<h1 class="stage-post-title">' +
      esc(post.title) +
      "</h1>" +
      '<p class="stage-post-body">' +
      esc(post.body) +
      "</p>" +
      '<div class="stage-post-footer">' +
      '<span class="stage-post-source">Source : ' +
      esc(post.source) +
      "</span>" +
      footerRightHtml +
      "</div>" +
      "</article>" +
      "</div>";
  }

  function renderGrandReveal() {
    var rev = state.reveal || { step: 1 };

    // STEP 1: The True Infos that participated
    if (rev.step === 1) {
      var trueList = rev.true_infos_reveal || [];
      if (!trueList.length) {
        els.canvas.innerHTML =
          '<div class="nb-card stage-centered-box">' +
          '<span class="nb-badge nb-badge-blue">Étape 1/3</span>' +
          "<h1>Aucune vraie info jouée dans cette session</h1>" +
          "</div>";
        return;
      }
      var cardsHtml = trueList
        .map(function (ti) {
          var fooled = ti.fooled_teams || [];
          var fooledHtml = fooled.length
            ? '<div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">' +
              '<span style="font-size:0.82rem; font-weight:700; color:var(--red);">Ont voté FAUX :</span>' +
              fooled
                .map(function (ft) {
                  return '<span class="nb-badge nb-badge-red">' + esc(ft.display_name) + "</span>";
                })
                .join("") +
              "</div>"
            : '<span class="nb-badge nb-badge-blue">Aucune équipe piégée · 100 % Vrai reconnu</span>';

          return (
            '<div class="nb-card reveal-true-card">' +
            '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
            '<span class="nb-badge nb-badge-blue">VRAIE INFO ✓</span>' +
            '<span class="nb-badge nb-badge-subtle">Défendue par ' +
            esc(ti.author_name) +
            "</span>" +
            "</div>" +
            '<h2 class="reveal-true-title">' +
            esc(ti.title) +
            "</h2>" +
            '<div style="font-family:var(--font-mono); font-size:0.8rem; color:var(--ink-muted);">Source réelle : ' +
            esc(ti.source) +
            "</div>" +
            fooledHtml +
            "</div>"
          );
        })
        .join("");

      els.canvas.innerHTML = '<div class="reveal-true-grid">' + cardsHtml + "</div>";
      return;
    }

    // STEP 2: Top 3 Intox + Compact Table of Others
    if (rev.step === 2) {
      var top3 = rev.fake_news_top3 || [];
      var others = rev.fake_news_others || [];

      if (!top3.length) {
        els.canvas.innerHTML =
          '<div class="nb-card stage-centered-box">' +
          '<span class="nb-badge nb-badge-red">Étape 2/3</span>' +
          "<h1>Aucune intox Red Team soumise dans cette session</h1>" +
          "</div>";
        return;
      }

      var top3Html = top3
        .map(function (fn) {
          var fooledNames = (fn.fooled_teams || [])
            .map(function (t) {
              return esc(t.display_name);
            })
            .join(" • ");
          var denom = fn.opponents_count || 3;
          return (
            '<div class="nb-card reveal-intox-card">' +
            '<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
            '<div style="display:flex; align-items:center; gap:8px;">' +
            '<span class="nb-badge ' +
            (fn.rank === 1 ? "nb-badge-yellow" : "nb-badge-dark") +
            '">TOP #' +
            fn.rank +
            "</span>" +
            '<span class="nb-badge nb-badge-subtle">Par ' +
            esc(fn.author_name) +
            "</span>" +
            "</div>" +
            '<span class="nb-badge nb-badge-red">' +
            fn.fooled_count +
            " / " +
            denom +
            " piégée" +
            (fn.fooled_count > 1 ? "s" : "") +
            "</span>" +
            "</div>" +
            '<h3 class="reveal-intox-title">' +
            esc(fn.title) +
            "</h3>" +
            '<div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; font-size:0.82rem;">' +
            '<span class="nb-badge nb-badge-blue" style="font-size:0.74rem;">Mécanisme : ' +
            esc(fn.target_mechanism_label) +
            "</span>" +
            '<span style="color:var(--ink-muted);">' +
            (fooledNames ? "Piégés : " + fooledNames : "0 équipe piégée") +
            "</span>" +
            "</div>" +
            "</div>"
          );
        })
        .join("");

      var othersRows = others.length
        ? others
            .map(function (fn) {
              var denom = fn.opponents_count || 3;
              return (
                "<tr>" +
                '<td><span class="nb-badge nb-badge-subtle">#' +
                fn.rank +
                "</span></td>" +
                '<td class="reveal-td-title" title="' +
                esc(fn.title) +
                '">' +
                esc(fn.title) +
                "</td>" +
                "<td><strong>" +
                esc(fn.author_name) +
                "</strong></td>" +
                '<td style="font-size:0.8rem;">' +
                esc(fn.target_mechanism_label) +
                "</td>" +
                '<td><span class="nb-badge ' +
                (fn.fooled_count > 0 ? "nb-badge-red" : "nb-badge-subtle") +
                '">' +
                fn.fooled_count +
                "/" +
                denom +
                "</span></td>" +
                "</tr>"
              );
            })
            .join("")
        : '<tr><td colspan="5" style="text-align:center; color:var(--ink-muted); padding:20px;">Aucune autre intox soumise.</td></tr>';

      els.canvas.innerHTML =
        '<div class="reveal-step2-layout">' +
        '<div class="reveal-top3-col">' +
        top3Html +
        "</div>" +
        '<div class="nb-card reveal-others-card">' +
        '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<h3 style="font-size:1.1rem;">Les autres intox Red Team</h3>' +
        '<span class="nb-badge nb-badge-subtle">Récapitulatif</span>' +
        "</div>" +
        '<table class="reveal-compact-table">' +
        "<thead><tr><th>#</th><th>Intox</th><th>Auteur</th><th>Mécanisme imposé</th><th>Piégés</th></tr></thead>" +
        "<tbody>" +
        othersRows +
        "</tbody>" +
        "</table>" +
        "</div>" +
        "</div>";
      return;
    }

    // STEP 3: Podium Final + 2 Distinctions
    var rowsHtml = (rev.standings || [])
      .map(function (s) {
        return (
          '<div class="nb-card podium-row ' +
          (s.rank === 1 ? "is-first" : "") +
          '">' +
          '<div class="podium-rank">#' +
          s.rank +
          "</div>" +
          "<div>" +
          '<div class="podium-team-title">' +
          esc(s.display_name) +
          "</div>" +
          '<div class="podium-breakdown">' +
          "<span>Blue : <strong>" +
          s.blue_pts +
          " pts</strong> (" +
          s.blue_correct_verdicts +
          " verdicts, " +
          s.blue_exact_mechs +
          " méca.)</span>" +
          "<span>· Red : <strong>" +
          s.red_pts +
          " pts</strong> (" +
          s.fooled_opponents_count +
          " piégés)</span>" +
          "<span>· Oral : <strong>" +
          s.oral_pts +
          " pts</strong></span>" +
          "</div>" +
          "</div>" +
          '<div class="podium-total-pts">' +
          s.total_pts +
          " pts</div>" +
          "</div>"
        );
      })
      .join("");

    var dist = rev.distinctions || {};
    var bluff = dist.best_bluff || {};
    var reb = dist.best_rebuttal || {};

    els.canvas.innerHTML =
      '<div class="reveal-podium-layout">' +
      '<div class="podium-standings-col">' +
      rowsHtml +
      "</div>" +
      '<div class="distinctions-col">' +
      '<div class="nb-card distinction-card">' +
      '<div class="distinction-banner nb-card-red">' +
      "<span>Meilleur bluff Red Team</span>" +
      EVOX.logoHTML("white") +
      "</div>" +
      '<div class="distinction-body">' +
      '<div class="distinction-winner">' +
      esc(bluff.display_name || "—") +
      "</div>" +
      '<p style="color:var(--ink-muted); font-size:0.96rem;">' +
      (bluff.fooled_count || 0) +
      " équipe(s) adverse(s) piégée(s) · <strong>" +
      (bluff.axis_pts || 0) +
      " pts</strong> d'impact Red & Défense</p>" +
      "</div>" +
      "</div>" +
      '<div class="nb-card distinction-card">' +
      '<div class="distinction-banner nb-card-blue">' +
      "<span>Meilleure réfutation Blue Team</span>" +
      EVOX.logoHTML("white") +
      "</div>" +
      '<div class="distinction-body">' +
      '<div class="distinction-winner">' +
      esc(reb.display_name || "—") +
      "</div>" +
      '<p style="color:var(--ink-muted); font-size:0.96rem;">' +
      (reb.correct_verdicts || 0) +
      " bons verdicts, " +
      (reb.exact_mechs || 0) +
      " mécanisme(s) démasqué(s) · <strong>" +
      (reb.axis_pts || 0) +
      " pts</strong> Blue & Contre-attaque</p>" +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>";
  }

  function render() {
    if (!state) return;
    updateHeader();

    var sigObj = {
      phase: state.phase,
      transition: state.transition,
      teams: state.teams,
      icebreaker: state.icebreaker,
      red_team: state.red_team,
      blue_team: state.blue_team,
      reveal: state.reveal,
    };
    var nextSig = JSON.stringify(sigObj);
    if (nextSig === currentRenderSignature) return;
    currentRenderSignature = nextSig;

    if (state.phase === "LOBBY") renderLobby();
    else if (state.phase === "TRANSITION") renderTransition();
    else if (state.phase === "ICEBREAKER") renderIcebreaker();
    else if (state.phase === "RED_TEAM") renderRedTeam();
    else if (state.phase === "BLUE_TEAM") renderBlueTeam();
    else if (state.phase === "GRAND_REVEAL") renderGrandReveal();
  }

  async function pollState() {
    if (pollBusy) return;
    pollBusy = true;
    try {
      var data = await EVOX.api("api/state?role=stage");
      state = data;
      EVOX.Timer.sync(data.server_now_ts, data.timer);

      var soundKey =
        data.phase +
        ":" +
        (data.transition ? data.transition.to : "") +
        ":" +
        (data.icebreaker ? data.icebreaker.index : "") +
        ":" +
        (data.blue_team ? data.blue_team.post_index + "_" + data.blue_team.subphase : "") +
        ":" +
        (data.reveal ? data.reveal.step : "");

      if (lastSoundKey !== null && lastSoundKey !== soundKey) {
        if (data.phase === "GRAND_REVEAL") {
          EVOX.Audio.play("reveal");
        } else {
          EVOX.Audio.play("phase");
        }
      }
      lastSoundKey = soundKey;

      render();
    } catch (_err) {
      // Keep projector display stable if Wi-Fi blips
    } finally {
      pollBusy = false;
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    els.logoSlot = document.getElementById("stage-logo");
    els.phaseBadge = document.getElementById("stage-phase-badge");
    els.timerBox = document.getElementById("stage-timer");
    els.audioBtn = document.getElementById("stage-audio-btn");
    els.canvas = document.getElementById("stage-canvas");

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
