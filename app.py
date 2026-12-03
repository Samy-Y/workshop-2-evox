import functools
import hmac
import json
import os
import random
import secrets
import time
from flask import (
    Flask,
    jsonify,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
)

from db import (
    close_db,
    ensure_db_initialized,
    get_db,
    load_workshop_json,
    reset_session_db,
    save_workshop_json,
    sync_reference_tables,
)

PHASES = ("LOBBY", "TRANSITION", "ICEBREAKER", "RED_TEAM", "BLUE_TEAM", "GRAND_REVEAL")
BLUE_SUBPHASES = ("VOTING", "DEFENSE", "REBUTTAL", "SCORING")

DEFAULT_DURATIONS = {
    "RED_TEAM": 1800,
    "VOTING": 60,
    "DEFENSE": 30,
    "REBUTTAL": 45,
    "SCORING": 45,
}

PHASE_DISPLAY_NAMES = {
    "LOBBY": "Inscription des équipes",
    "TRANSITION": "Pause / Transition",
    "ICEBREAKER": "Brise-glace (#1–#3)",
    "RED_TEAM": "Phase Red Team",
    "BLUE_TEAM": "Phase Blue Team",
    "GRAND_REVEAL": "Grand Reveal & Podium",
}

TRANSITION_DEFAULT_LABELS = {
    "LOBBY": "Pause en cours — Reprise imminente",
    "ICEBREAKER": "Le Brise-glace démarre dans un instant — Préparez vos téléphones",
    "RED_TEAM": "Présentation des outils — La phase Red Team arrive bientôt",
    "BLUE_TEAM": "Fin de la rédaction Red Team — Place aux débats Blue Team !",
    "GRAND_REVEAL": "Délibération finale — Le Grand Reveal commence dans un instant !",
}


def get_presenter_pin():
    return os.environ.get("PRESENTER_PIN", "2026")


def parse_members_list(raw_members):
    if not raw_members:
        return []
    if isinstance(raw_members, list):
        items = raw_members
    else:
        s = str(raw_members).strip()
        if not s:
            return []
        if s.startswith("["):
            try:
                parsed = json.loads(s)
                items = parsed if isinstance(parsed, list) else [s]
            except ValueError:
                items = [s]
        elif "•" in s:
            items = s.split("•")
        elif "," in s:
            items = s.split(",")
        else:
            items = [s]

    cleaned = []
    for item in items:
        val = " ".join(str(item or "").split())[:45]
        if val:
            cleaned.append(val)
    return cleaned[:8]


def format_members_bullet(members_list):
    return " • ".join(members_list)


def parse_raw_facts(raw_val):
    if not raw_val:
        return []
    if isinstance(raw_val, list):
        items = raw_val
    else:
        try:
            parsed = json.loads(str(raw_val))
            items = parsed if isinstance(parsed, list) else []
        except ValueError:
            items = []
    return [str(x).strip() for x in items if str(x or "").strip()]


def create_app(test_config=None):
    app = Flask(__name__, static_folder="static", template_folder="templates")
    app.config["JSON_AS_ASCII"] = False
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

    if test_config:
        app.config.update(test_config)

    ensure_db_initialized(app)
    app.teardown_appcontext(close_db)

    @app.after_request
    def add_no_cache_headers(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
            response.headers["Pragma"] = "no-cache"
            response.headers["Expires"] = "0"
        return response

    # ------------------------------------------------------------------
    # HTML Routes (relative-URL friendly)
    # ------------------------------------------------------------------
    @app.route("/")
    def index():
        return render_template("index.html")

    @app.route("/stage")
    def stage():
        return render_template("stage.html")

    @app.route("/stage/")
    def stage_slash():
        return redirect("../stage", code=302)

    @app.route("/presenter")
    def presenter():
        return render_template("presenter.html")

    @app.route("/presenter/")
    def presenter_slash():
        return redirect("../presenter", code=302)

    @app.route("/data")
    def presenter_data_page():
        return render_template("presenter.html")

    @app.route("/data/")
    def presenter_data_page_slash():
        return redirect("../data", code=302)

    @app.route("/favicon.ico")
    def favicon():
        return send_from_directory(
            os.path.join(app.static_folder, "assets"),
            "favicon.ico",
            mimetype="image/x-icon",
        )

    # ------------------------------------------------------------------
    # Auth Helpers
    # ------------------------------------------------------------------
    def is_presenter_authenticated():
        if session.get("is_presenter") is True:
            return True
        header_pin = request.headers.get("X-Presenter-Pin", "")
        expected_pin = get_presenter_pin()
        if header_pin and hmac.compare_digest(str(header_pin), str(expected_pin)):
            return True
        return False

    def require_presenter(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            if not is_presenter_authenticated():
                return jsonify({"error": "Non autorisé — code PIN animateur requis."}), 401
            return fn(*args, **kwargs)

        return wrapper

    # ------------------------------------------------------------------
    # Timer & Data Helpers
    # ------------------------------------------------------------------
    def compute_timer_dict(state_row, now_ts):
        running = bool(state_row["timer_running"])
        end_ts = state_row["timer_end_ts"]
        duration_sec = float(state_row["timer_duration_sec"] or 0.0)
        if running and end_ts is not None:
            remaining = max(0.0, float(end_ts) - now_ts)
        else:
            remaining = max(0.0, float(state_row["timer_remaining_sec"] or 0.0))
        return {
            "running": running,
            "end_ts": float(end_ts) if (running and end_ts is not None) else None,
            "remaining_sec": round(remaining, 2),
            "duration_sec": round(duration_sec, 2),
        }

    def set_timer_on_conn(conn, duration_sec, auto_start=True, now_ts=None):
        now_ts = now_ts or time.time()
        dur = max(0.0, float(duration_sec))
        if auto_start and dur > 0:
            conn.execute(
                """
                UPDATE workshop_state
                SET timer_running = 1,
                    timer_end_ts = ?,
                    timer_remaining_sec = ?,
                    timer_duration_sec = ?,
                    updated_at = ?
                WHERE id = 1
                """,
                (now_ts + dur, dur, dur, now_ts),
            )
        else:
            conn.execute(
                """
                UPDATE workshop_state
                SET timer_running = 0,
                    timer_end_ts = NULL,
                    timer_remaining_sec = ?,
                    timer_duration_sec = ?,
                    updated_at = ?
                WHERE id = 1
                """,
                (dur, dur, now_ts),
            )

    def get_team_display_name(team_row):
        name = (team_row["name"] or "").strip()
        return name if name else team_row["slot_label"]

    def fetch_teams_map(conn):
        rows = conn.execute("SELECT * FROM teams ORDER BY id ASC").fetchall()
        return {r["id"]: r for r in rows}

    def fetch_mechanisms_list(conn):
        rows = conn.execute("SELECT id, label FROM mechanisms ORDER BY sort_order ASC").fetchall()
        return [{"id": r["id"], "label": r["label"]} for r in rows]

    def get_durations_map(conn):
        durations = dict(DEFAULT_DURATIONS)
        row = conn.execute("SELECT value FROM meta WHERE key = 'workshop_meta'").fetchone()
        if row:
            try:
                meta = json.loads(row["value"])
                ds = meta.get("durations_sec") or {}
                if isinstance(ds.get("red_team"), (int, float)) and ds["red_team"] > 0:
                    durations["RED_TEAM"] = float(ds["red_team"])
                if isinstance(ds.get("blue_voting"), (int, float)) and ds["blue_voting"] > 0:
                    durations["VOTING"] = float(ds["blue_voting"])
                if isinstance(ds.get("blue_defense"), (int, float)) and ds["blue_defense"] > 0:
                    durations["DEFENSE"] = float(ds["blue_defense"])
                if isinstance(ds.get("blue_rebuttal"), (int, float)) and ds["blue_rebuttal"] > 0:
                    durations["REBUTTAL"] = float(ds["blue_rebuttal"])
                if isinstance(ds.get("blue_scoring"), (int, float)) and ds["blue_scoring"] > 0:
                    durations["SCORING"] = float(ds["blue_scoring"])
            except Exception:
                pass
        return durations

    def autofill_missing_red_posts(conn, ensure_team_names=False):
        now_ts = time.time()
        if ensure_team_names:
            teams = conn.execute("SELECT * FROM teams ORDER BY id ASC").fetchall()
            for t in teams:
                if not t["joined"] or not (t["name"] or "").strip():
                    default_name = (t["name"] or "").strip() or f"Équipe {t['id']}"
                    m_list = parse_members_list(t["members"]) or ["Mode démo"]
                    conn.execute(
                        "UPDATE teams SET name = ?, members = ?, joined = 1 WHERE id = ?",
                        (default_name, json.dumps(m_list, ensure_ascii=False), t["id"]),
                    )

        missing_cards = conn.execute(
            """
            SELECT rc.card_number, rc.team_id, rc.sample_title, rc.sample_body, rc.sample_source
            FROM red_cards rc
            JOIN red_submissions rs ON rs.card_number = rc.card_number
            WHERE rs.submitted = 0
            ORDER BY rc.card_number ASC
            """
        ).fetchall()

        filled_count = 0
        for c in missing_cards:
            conn.execute(
                """
                UPDATE red_submissions
                SET title = ?, body = ?, source = ?, submitted = 1, is_autofilled = 1, updated_at = ?
                WHERE card_number = ?
                """,
                (c["sample_title"], c["sample_body"], c["sample_source"], now_ts, c["card_number"]),
            )
            filled_count += 1
        return filled_count

    def get_active_blue_team_ids(conn):
        teams = conn.execute("SELECT id, joined FROM teams ORDER BY id ASC").fetchall()
        posts = conn.execute("SELECT DISTINCT author_team_id FROM blue_posts").fetchall()
        post_authors = {p["author_team_id"] for p in posts}
        active = [t["id"] for t in teams if t["joined"] or t["id"] in post_authors]
        return active if active else [1, 2, 3, 4]

    def generate_shuffled_blue_deck(conn, force_regenerate=False):
        vote_count = conn.execute("SELECT COUNT(*) AS cnt FROM blue_votes").fetchone()["cnt"]
        existing_count = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]

        # Preserve deck once votes are cast; otherwise allow clean regeneration if new posts arrived
        if existing_count > 0 and vote_count > 0 and not force_regenerate:
            subs = conn.execute(
                "SELECT card_number, title, body, source FROM red_submissions WHERE submitted = 1"
            ).fetchall()
            for s in subs:
                conn.execute(
                    """
                    UPDATE blue_posts
                    SET title = ?, body = ?, source = ?
                    WHERE card_number = ? AND is_true = 0
                    """,
                    (s["title"], s["body"], s["source"], s["card_number"]),
                )
            return

        conn.execute("DELETE FROM blue_votes")
        conn.execute("DELETE FROM blue_posts")

        # Only include actually submitted Red Team posts (missing posts are ignored, non-blocking)
        submitted_red = conn.execute(
            """
            SELECT rc.card_number, rc.team_id, rc.target_mechanism_id,
                   rs.title, rs.body, rs.source
            FROM red_cards rc
            JOIN red_submissions rs ON rs.card_number = rc.card_number
            WHERE rs.submitted = 1
              AND TRIM(rs.title) != ''
              AND TRIM(rs.body) != ''
            ORDER BY rc.card_number ASC
            """
        ).fetchall()

        teams_with_subs = {r["team_id"] for r in submitted_red}
        if not teams_with_subs:
            conn.execute("UPDATE workshop_state SET blue_post_index = 0 WHERE id = 1")
            return

        true_rows = conn.execute(
            "SELECT team_id, title, body, source FROM true_infos ORDER BY team_id ASC"
        ).fetchall()

        teams_rows = conn.execute("SELECT id, joined FROM teams ORDER BY id ASC").fetchall()
        participating_teams = sorted(
            {t["id"] for t in teams_rows if t["joined"]} | teams_with_subs
        )

        team_buckets = {}
        for tid in sorted(teams_with_subs):
            team_buckets[tid] = []

        for r in submitted_red:
            team_buckets[r["team_id"]].append(
                {
                    "author_team_id": r["team_id"],
                    "is_true": 0,
                    "card_number": r["card_number"],
                    "target_mechanism_id": r["target_mechanism_id"],
                    "title": r["title"].strip(),
                    "body": r["body"].strip(),
                    "source": r["source"].strip(),
                }
            )

        # Associated True Info is ONLY included for teams that submitted at least 1 post!
        # Teams with 0 submitted posts have their missing posts AND associated true info ignored.
        for tr in true_rows:
            if tr["team_id"] not in teams_with_subs:
                continue
            team_buckets[tr["team_id"]].append(
                {
                    "author_team_id": tr["team_id"],
                    "is_true": 1,
                    "card_number": None,
                    "target_mechanism_id": None,
                    "title": tr["title"].strip(),
                    "body": tr["body"].strip(),
                    "source": tr["source"].strip(),
                }
            )

        # Assign balanced rebuttal teams from active participating opponents
        for t_id, bucket in team_buckets.items():
            random.shuffle(bucket)
            opponents = [x for x in participating_teams if x != t_id]
            if not opponents:
                opponents = [x for x in (1, 2, 3, 4) if x != t_id]
            random.shuffle(opponents)
            for idx, item in enumerate(bucket):
                item["rebuttal_team_id"] = opponents[idx % len(opponents)]

        # Non-consecutive shuffle across all included slots
        ordered = []
        prev_team = None
        total_slots = sum(len(b) for b in team_buckets.values())
        active_bucket_ids = sorted(team_buckets.keys())

        for k in range(total_slots):
            slots_left = total_slots - k
            remaining_any = [tid for tid in active_bucket_ids if len(team_buckets[tid]) > 0]
            eligible = [tid for tid in remaining_any if tid != prev_team]
            pool = eligible if eligible else remaining_any
            urgent = [tid for tid in pool if len(team_buckets[tid]) > (slots_left // 2)]
            chosen_team = random.choice(urgent if urgent else pool)
            ordered.append(team_buckets[chosen_team].pop())
            prev_team = chosen_team

        for idx, item in enumerate(ordered):
            conn.execute(
                """
                INSERT INTO blue_posts (
                    passage_order, author_team_id, rebuttal_team_id,
                    is_true, card_number, target_mechanism_id,
                    title, body, source, defense_bonus, rebuttal_bonus
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
                """,
                (
                    idx,
                    item["author_team_id"],
                    item["rebuttal_team_id"],
                    item["is_true"],
                    item["card_number"],
                    item["target_mechanism_id"],
                    item["title"],
                    item["body"],
                    item["source"],
                ),
            )

        conn.execute("UPDATE workshop_state SET blue_post_index = 0 WHERE id = 1")

    # ------------------------------------------------------------------
    # Scoring & Grand Reveal Engine
    # ------------------------------------------------------------------
    def compute_full_results(conn, state_row):
        teams_map = fetch_teams_map(conn)
        mechs_map = {m["id"]: m["label"] for m in fetch_mechanisms_list(conn)}
        posts = conn.execute("SELECT * FROM blue_posts ORDER BY passage_order ASC").fetchall()
        votes = conn.execute("SELECT * FROM blue_votes").fetchall()
        active_ids = set(get_active_blue_team_ids(conn))

        votes_by_post = {}
        for v in votes:
            votes_by_post.setdefault(v["post_id"], {})[v["team_id"]] = v

        stats = {}
        for t_id, t_row in teams_map.items():
            m_list = parse_members_list(t_row["members"])
            stats[t_id] = {
                "team_id": t_id,
                "slot_label": t_row["slot_label"],
                "display_name": get_team_display_name(t_row),
                "members_list": m_list,
                "members": format_members_bullet(m_list),
                "joined": bool(t_row["joined"]),
                "is_active": bool(t_row["joined"] or t_id in active_ids),
                "blue_verdict_pts": 0,
                "blue_mech_pts": 0,
                "blue_correct_verdicts": 0,
                "blue_exact_mechs": 0,
                "red_pts": 0,
                "fooled_opponents_count": 0,
                "oral_defense_pts": 0,
                "oral_rebuttal_pts": 0,
            }

        true_infos_reveal = []
        fake_news_list = []

        for p in posts:
            p_votes = votes_by_post.get(p["id"], {})
            author_id = p["author_team_id"]
            rebuttal_id = p["rebuttal_team_id"]
            is_true = bool(p["is_true"])

            stats[author_id]["oral_defense_pts"] += int(p["defense_bonus"] or 0)
            stats[rebuttal_id]["oral_rebuttal_pts"] += int(p["rebuttal_bonus"] or 0)

            opponents = sorted(tid for tid in active_ids if tid != author_id)
            if not opponents:
                opponents = [tid for tid in (1, 2, 3, 4) if tid != author_id]

            if is_true:
                fooled_on_true = []
                correct_on_true = []
                for opp_id in opponents:
                    v = p_votes.get(opp_id)
                    if v is None:
                        continue
                    if bool(v["verdict"]) is True:
                        stats[opp_id]["blue_verdict_pts"] += 2
                        stats[opp_id]["blue_correct_verdicts"] += 1
                        correct_on_true.append(
                            {
                                "team_id": opp_id,
                                "display_name": stats[opp_id]["display_name"],
                            }
                        )
                    else:
                        fooled_on_true.append(
                            {
                                "team_id": opp_id,
                                "display_name": stats[opp_id]["display_name"],
                            }
                        )
                true_infos_reveal.append(
                    {
                        "post_id": p["id"],
                        "passage_order": p["passage_order"] + 1,
                        "author_team_id": author_id,
                        "author_name": stats[author_id]["display_name"],
                        "title": p["title"],
                        "body": p["body"],
                        "source": p["source"],
                        "fooled_teams": fooled_on_true,
                        "correct_teams": correct_on_true,
                    }
                )
            else:
                fooled_teams = []
                exact_mech_teams = []
                for opp_id in opponents:
                    v = p_votes.get(opp_id)
                    if v is None:
                        continue
                    if bool(v["verdict"]) is True:
                        stats[author_id]["red_pts"] += 2
                        stats[author_id]["fooled_opponents_count"] += 1
                        fooled_teams.append(
                            {
                                "team_id": opp_id,
                                "display_name": stats[opp_id]["display_name"],
                            }
                        )
                    else:
                        stats[opp_id]["blue_verdict_pts"] += 2
                        stats[opp_id]["blue_correct_verdicts"] += 1
                        if v["mechanism_id"] and v["mechanism_id"] == p["target_mechanism_id"]:
                            stats[opp_id]["blue_mech_pts"] += 2
                            stats[opp_id]["blue_exact_mechs"] += 1
                            exact_mech_teams.append(
                                {
                                    "team_id": opp_id,
                                    "display_name": stats[opp_id]["display_name"],
                                }
                            )

                fake_news_list.append(
                    {
                        "post_id": p["id"],
                        "passage_order": p["passage_order"] + 1,
                        "card_number": p["card_number"],
                        "author_team_id": author_id,
                        "author_name": stats[author_id]["display_name"],
                        "title": p["title"],
                        "body": p["body"],
                        "source": p["source"],
                        "target_mechanism_id": p["target_mechanism_id"],
                        "target_mechanism_label": mechs_map.get(p["target_mechanism_id"], ""),
                        "fooled_count": len(fooled_teams),
                        "opponents_count": len(opponents),
                        "fooled_teams": fooled_teams,
                        "exact_mech_count": len(exact_mech_teams),
                        "exact_mech_teams": exact_mech_teams,
                        "defense_bonus": int(p["defense_bonus"] or 0),
                    }
                )

        fake_news_sorted = sorted(
            fake_news_list,
            key=lambda x: (
                -x["fooled_count"],
                x["exact_mech_count"],
                -x["defense_bonus"],
                x["card_number"] or 0,
            ),
        )
        for idx, fn in enumerate(fake_news_sorted, start=1):
            fn["rank"] = idx

        standings_all = []
        for t_id in (1, 2, 3, 4):
            s = stats[t_id]
            s["blue_pts"] = s["blue_verdict_pts"] + s["blue_mech_pts"]
            s["oral_pts"] = s["oral_defense_pts"] + s["oral_rebuttal_pts"]
            s["bluff_axis_pts"] = s["red_pts"] + s["oral_defense_pts"]
            s["rebuttal_axis_pts"] = s["blue_pts"] + s["oral_rebuttal_pts"]
            s["total_pts"] = s["blue_pts"] + s["red_pts"] + s["oral_pts"]
            standings_all.append(s)

        standings_all.sort(
            key=lambda s: (
                -int(s["is_active"]),
                -s["total_pts"],
                -s["blue_exact_mechs"],
                -s["fooled_opponents_count"],
                -s["oral_pts"],
                s["team_id"],
            )
        )
        for idx, s in enumerate(standings_all, start=1):
            s["rank"] = idx

        active_standings = [s for s in standings_all if s["is_active"]]
        if len(active_standings) < 2:
            active_standings = standings_all

        bluff_override = state_row["best_bluff_override"]
        if bluff_override in stats:
            best_bluff_team = stats[bluff_override]
        else:
            best_bluff_team = sorted(
                active_standings,
                key=lambda s: (
                    -s["red_pts"],
                    -s["oral_defense_pts"],
                    -s["total_pts"],
                    s["team_id"],
                ),
            )[0]

        rebuttal_override = state_row["best_rebuttal_override"]
        if rebuttal_override in stats:
            best_rebuttal_team = stats[rebuttal_override]
        else:
            best_rebuttal_team = sorted(
                active_standings,
                key=lambda s: (
                    -s["rebuttal_axis_pts"],
                    -s["oral_rebuttal_pts"],
                    -s["blue_exact_mechs"],
                    -s["total_pts"],
                    s["team_id"],
                ),
            )[0]

        distinctions = {
            "best_bluff": {
                "title": "Meilleur bluff Red Team",
                "team_id": best_bluff_team["team_id"],
                "display_name": best_bluff_team["display_name"],
                "slot_label": best_bluff_team["slot_label"],
                "fooled_count": best_bluff_team["fooled_opponents_count"],
                "red_pts": best_bluff_team["red_pts"],
                "oral_defense_pts": best_bluff_team["oral_defense_pts"],
                "axis_pts": best_bluff_team["bluff_axis_pts"],
            },
            "best_rebuttal": {
                "title": "Meilleure réfutation Blue Team",
                "team_id": best_rebuttal_team["team_id"],
                "display_name": best_rebuttal_team["display_name"],
                "slot_label": best_rebuttal_team["slot_label"],
                "correct_verdicts": best_rebuttal_team["blue_correct_verdicts"],
                "exact_mechs": best_rebuttal_team["blue_exact_mechs"],
                "blue_pts": best_rebuttal_team["blue_pts"],
                "oral_rebuttal_pts": best_rebuttal_team["oral_rebuttal_pts"],
                "axis_pts": best_rebuttal_team["rebuttal_axis_pts"],
            },
        }

        return {
            "true_infos_reveal": true_infos_reveal,
            "fake_news_top3": fake_news_sorted[:3],
            "fake_news_others": fake_news_sorted[3:],
            "standings": standings_all,
            "active_standings": active_standings,
            "distinctions": distinctions,
        }

    # ------------------------------------------------------------------
    # GET /api/state (Strictly Cloisonned by Role)
    # ------------------------------------------------------------------
    @app.route("/api/state", methods=["GET"])
    def api_state():
        conn = get_db()
        now_ts = time.time()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
        role = (request.args.get("role") or "player").strip().lower()
        phase = state["phase"]
        timer = compute_timer_dict(state, now_ts)

        meta_row = conn.execute("SELECT value FROM meta WHERE key = 'workshop_meta'").fetchone()
        workshop_meta = json.loads(meta_row["value"]) if meta_row else {}

        teams_rows = conn.execute("SELECT * FROM teams ORDER BY id ASC").fetchall()
        public_teams = []
        for t in teams_rows:
            m_list = parse_members_list(t["members"])
            public_teams.append(
                {
                    "id": t["id"],
                    "slot_label": t["slot_label"],
                    "name": t["name"],
                    "display_name": get_team_display_name(t),
                    "members_list": m_list,
                    "members": format_members_bullet(m_list),
                    "joined": bool(t["joined"]),
                }
            )

        transition_info = {
            "to": state["transition_to"],
            "to_label": PHASE_DISPLAY_NAMES.get(state["transition_to"], state["transition_to"]),
            "label": state["transition_label"]
            or TRANSITION_DEFAULT_LABELS.get(state["transition_to"], "Pause en cours"),
        }

        # ==============================================================
        # ROLE 1: PRESENTER (Requires PIN authentication)
        # ==============================================================
        if role == "presenter":
            if not is_presenter_authenticated():
                return jsonify({"authenticated": False, "error": "PIN requis"}), 401

            ib_questions = conn.execute(
                "SELECT * FROM icebreaker_questions ORDER BY idx ASC"
            ).fetchall()
            ib_votes = conn.execute("SELECT * FROM icebreaker_votes").fetchall()
            ib_votes_map = {}
            for v in ib_votes:
                ib_votes_map.setdefault(v["question_idx"], {})[str(v["team_id"])] = (
                    "vrai" if v["vote"] else "faux"
                )

            red_rows = conn.execute(
                """
                SELECT rc.*, rs.title AS sub_title, rs.body AS sub_body,
                       rs.source AS sub_source, rs.submitted, rs.is_autofilled, rs.updated_at,
                       m.label AS target_mechanism_label
                FROM red_cards rc
                JOIN red_submissions rs ON rs.card_number = rc.card_number
                JOIN mechanisms m ON m.id = rc.target_mechanism_id
                ORDER BY rc.team_id ASC, rc.sort_order ASC
                """
            ).fetchall()

            mechs_list = fetch_mechanisms_list(conn)
            mechs_map = {m["id"]: m["label"] for m in mechs_list}

            blue_posts_rows = conn.execute(
                "SELECT * FROM blue_posts ORDER BY passage_order ASC"
            ).fetchall()
            blue_votes_rows = conn.execute("SELECT * FROM blue_votes").fetchall()
            bvotes_by_post = {}
            for bv in blue_votes_rows:
                bvotes_by_post.setdefault(bv["post_id"], {})[str(bv["team_id"])] = {
                    "team_id": bv["team_id"],
                    "verdict": "vrai" if bv["verdict"] else "faux",
                    "mechanism_id": bv["mechanism_id"],
                    "mechanism_label": mechs_map.get(bv["mechanism_id"], "")
                    if bv["mechanism_id"]
                    else None,
                }

            blue_posts_payload = []
            for bp in blue_posts_rows:
                blue_posts_payload.append(
                    {
                        "id": bp["id"],
                        "passage_order": bp["passage_order"],
                        "author_team_id": bp["author_team_id"],
                        "rebuttal_team_id": bp["rebuttal_team_id"],
                        "is_true": bool(bp["is_true"]),
                        "card_number": bp["card_number"],
                        "target_mechanism_id": bp["target_mechanism_id"],
                        "target_mechanism_label": mechs_map.get(bp["target_mechanism_id"], "")
                        if bp["target_mechanism_id"]
                        else None,
                        "title": bp["title"],
                        "body": bp["body"],
                        "source": bp["source"],
                        "defense_bonus": bp["defense_bonus"],
                        "rebuttal_bonus": bp["rebuttal_bonus"],
                        "votes": bvotes_by_post.get(bp["id"], {}),
                    }
                )

            results = compute_full_results(conn, state)

            return jsonify(
                {
                    "authenticated": True,
                    "role": "presenter",
                    "server_now_ts": now_ts,
                    "workshop": workshop_meta,
                    "phase": phase,
                    "transition": transition_info,
                    "timer": timer,
                    "teams": [
                        {
                            **pt,
                            "has_device_lock": bool(tr["client_token"]),
                        }
                        for pt, tr in zip(public_teams, teams_rows)
                    ],
                    "icebreaker": {
                        "index": state["icebreaker_index"],
                        "questions": [
                            {
                                "idx": q["idx"],
                                "code": q["code"],
                                "statement": q["statement"],
                                "verdict": "vrai" if q["verdict"] else "faux",
                                "explanation": q["explanation"],
                                "votes": ib_votes_map.get(q["idx"], {}),
                            }
                            for q in ib_questions
                        ],
                    },
                    "mechanisms": mechs_list,
                    "red_team": {
                        "submitted_count": sum(1 for r in red_rows if r["submitted"]),
                        "total_expected": 8,
                        "cards": [
                            {
                                "card_number": r["card_number"],
                                "team_id": r["team_id"],
                                "sort_order": r["sort_order"],
                                "theme": r["theme"],
                                "constraint_1": r["constraint_1"],
                                "constraint_2": r["constraint_2"],
                                "hint": r["hint"],
                                "raw_facts": parse_raw_facts(r["raw_facts"]),
                                "target_mechanism_id": r["target_mechanism_id"],
                                "target_mechanism_label": r["target_mechanism_label"],
                                "submitted": bool(r["submitted"]),
                                "is_autofilled": bool(r["is_autofilled"]),
                                "title": r["sub_title"],
                                "body": r["sub_body"],
                                "source": r["sub_source"],
                            }
                            for r in red_rows
                        ],
                    },
                    "blue_team": {
                        "subphase": state["blue_subphase"],
                        "post_index": state["blue_post_index"],
                        "total_posts": len(blue_posts_payload),
                        "posts": blue_posts_payload,
                    },
                    "reveal": {
                        "step": state["reveal_step"],
                        "best_bluff_override": state["best_bluff_override"],
                        "best_rebuttal_override": state["best_rebuttal_override"],
                        **results,
                    },
                }
            )

        # ==============================================================
        # ROLE 2: STAGE (Projector 16:9 — Strict Anti-Spoiler Cloisonnement)
        # ==============================================================
        if role == "stage":
            payload = {
                "role": "stage",
                "server_now_ts": now_ts,
                "workshop": {
                    "title": workshop_meta.get("title", ""),
                    "edition": workshop_meta.get("edition", ""),
                    "short_url": workshop_meta.get("short_url", "txt.ma/workshop-2-evox"),
                },
                "phase": phase,
                "transition": transition_info,
                "timer": timer,
                "teams": public_teams,
            }

            if phase == "ICEBREAKER":
                # No vote distribution displayed on /stage during Icebreaker
                q_idx = state["icebreaker_index"]
                q_row = conn.execute(
                    "SELECT idx, code FROM icebreaker_questions WHERE idx = ?",
                    (q_idx,),
                ).fetchone()
                payload["icebreaker"] = {
                    "index": q_idx,
                    "code": q_row["code"] if q_row else f"#{q_idx + 1}",
                }

            elif phase == "RED_TEAM":
                sub_rows = conn.execute(
                    "SELECT team_id, submitted FROM red_submissions"
                ).fetchall()
                per_team = {str(tid): 0 for tid in (1, 2, 3, 4)}
                total_sub = 0
                for sr in sub_rows:
                    if sr["submitted"]:
                        per_team[str(sr["team_id"])] += 1
                        total_sub += 1
                payload["red_team"] = {
                    "submitted_count": total_sub,
                    "total_expected": 8,
                    "per_team_submitted": per_team,
                }

            elif phase == "BLUE_TEAM":
                subphase = state["blue_subphase"]
                p_idx = state["blue_post_index"]
                bp = conn.execute(
                    "SELECT * FROM blue_posts WHERE passage_order = ?",
                    (p_idx,),
                ).fetchone()
                total_posts = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM blue_posts"
                ).fetchone()["cnt"]

                post_stage = None
                if bp is not None:
                    v_count = conn.execute(
                        "SELECT COUNT(*) AS cnt FROM blue_votes WHERE post_id = ?",
                        (bp["id"],),
                    ).fetchone()["cnt"]
                    active_ids = get_active_blue_team_ids(conn)
                    expected_v = max(0, len([tid for tid in active_ids if tid != bp["author_team_id"]]))
                    post_stage = {
                        "id": bp["id"],
                        "title": bp["title"],
                        "body": bp["body"],
                        "source": bp["source"],
                        "votes_count": v_count,
                        "expected_votes": expected_v,
                    }
                    if subphase in ("DEFENSE", "REBUTTAL", "SCORING"):
                        teams_by_id = {t["id"]: t for t in public_teams}
                        post_stage["author_team_id"] = bp["author_team_id"]
                        post_stage["author_team_name"] = teams_by_id[bp["author_team_id"]][
                            "display_name"
                        ]
                        post_stage["rebuttal_team_id"] = bp["rebuttal_team_id"]
                        post_stage["rebuttal_team_name"] = teams_by_id[bp["rebuttal_team_id"]][
                            "display_name"
                        ]

                payload["blue_team"] = {
                    "subphase": subphase,
                    "post_index": p_idx,
                    "total_posts": total_posts,
                    "post": post_stage,
                }

            elif phase == "GRAND_REVEAL":
                step = state["reveal_step"]
                results = compute_full_results(conn, state)
                reveal_stage = {"step": step}
                if step == 1:
                    reveal_stage["true_infos_reveal"] = results["true_infos_reveal"]
                elif step == 2:
                    reveal_stage["fake_news_top3"] = results["fake_news_top3"]
                    reveal_stage["fake_news_others"] = results["fake_news_others"]
                else:
                    reveal_stage["standings"] = results["active_standings"]
                    reveal_stage["distinctions"] = results["distinctions"]
                payload["reveal"] = reveal_stage

            return jsonify(payload)

        # ==============================================================
        # ROLE 3: PLAYER (Mobile Representative — Scoped strictly to team_id)
        # ==============================================================
        req_token = (
            request.headers.get("X-Team-Token") or request.args.get("token") or ""
        ).strip()
        raw_team_id = request.args.get("team_id")
        team_id = int(raw_team_id) if (raw_team_id and raw_team_id.isdigit()) else None
        if team_id not in (1, 2, 3, 4):
            team_id = None

        teams_for_player = []
        for t_pub, t_row in zip(public_teams, teams_rows):
            owns_slot = bool(
                req_token and t_row["client_token"] and t_row["client_token"] == req_token
            )
            teams_for_player.append(
                {
                    **t_pub,
                    "owns_slot": owns_slot,
                    "device_free": t_row["client_token"] is None,
                }
            )

        payload = {
            "role": "player",
            "server_now_ts": now_ts,
            "phase": phase,
            "transition": transition_info,
            "timer": timer,
            "teams": teams_for_player,
            "my_team": None,
        }

        if team_id is None:
            return jsonify(payload)

        my_row = next(r for r in teams_rows if r["id"] == team_id)
        my_members = parse_members_list(my_row["members"])
        token_matches = bool(
            my_row["client_token"] is None
            or (req_token and my_row["client_token"] == req_token)
        )
        payload["my_team"] = {
            "id": my_row["id"],
            "slot_label": my_row["slot_label"],
            "name": my_row["name"],
            "display_name": get_team_display_name(my_row),
            "members_list": my_members,
            "members": format_members_bullet(my_members),
            "joined": bool(my_row["joined"]),
            "token_valid": token_matches,
        }

        if phase == "ICEBREAKER":
            q_idx = state["icebreaker_index"]
            q_row = conn.execute(
                "SELECT idx, code FROM icebreaker_questions WHERE idx = ?",
                (q_idx,),
            ).fetchone()
            v_row = conn.execute(
                "SELECT vote FROM icebreaker_votes WHERE question_idx = ? AND team_id = ?",
                (q_idx, team_id),
            ).fetchone()
            payload["icebreaker"] = {
                "index": q_idx,
                "code": q_row["code"] if q_row else f"#{q_idx + 1}",
                "my_vote": ("vrai" if v_row["vote"] else "faux") if v_row else None,
            }

        elif phase == "RED_TEAM":
            my_cards_rows = conn.execute(
                """
                SELECT rc.card_number, rc.sort_order, rc.theme,
                       rc.constraint_1, rc.constraint_2, rc.hint, rc.raw_facts,
                       rs.title, rs.body, rs.source, rs.submitted
                FROM red_cards rc
                JOIN red_submissions rs ON rs.card_number = rc.card_number
                WHERE rc.team_id = ?
                ORDER BY rc.sort_order ASC
                """,
                (team_id,),
            ).fetchall()
            my_true_row = conn.execute(
                "SELECT title, body, source FROM true_infos WHERE team_id = ?",
                (team_id,),
            ).fetchone()

            payload["red_team"] = {
                "cards": [
                    {
                        "card_number": c["card_number"],
                        "sort_order": c["sort_order"],
                        "theme": c["theme"],
                        "constraint_1": c["constraint_1"],
                        "constraint_2": c["constraint_2"],
                        "hint": c["hint"],
                        "raw_facts": parse_raw_facts(c["raw_facts"]),
                        "submission": {
                            "title": c["title"],
                            "body": c["body"],
                            "source": c["source"],
                            "submitted": bool(c["submitted"]),
                        },
                    }
                    for c in my_cards_rows
                ],
                "true_info": {
                    "title": my_true_row["title"],
                    "body": my_true_row["body"],
                    "source": my_true_row["source"],
                }
                if my_true_row
                else None,
            }

        elif phase == "BLUE_TEAM":
            subphase = state["blue_subphase"]
            p_idx = state["blue_post_index"]
            bp = conn.execute(
                "SELECT * FROM blue_posts WHERE passage_order = ?",
                (p_idx,),
            ).fetchone()
            total_posts = conn.execute(
                "SELECT COUNT(*) AS cnt FROM blue_posts"
            ).fetchone()["cnt"]

            if bp is not None:
                is_my_post = bp["author_team_id"] == team_id
                my_vote_row = conn.execute(
                    "SELECT verdict, mechanism_id FROM blue_votes WHERE post_id = ? AND team_id = ?",
                    (bp["id"], team_id),
                ).fetchone()

                blue_data = {
                    "subphase": subphase,
                    "post_index": p_idx,
                    "total_posts": total_posts,
                    "post": {
                        "id": bp["id"],
                        "title": bp["title"],
                        "body": bp["body"],
                        "source": bp["source"],
                    },
                    "is_my_post": is_my_post,
                    "mechanisms": fetch_mechanisms_list(conn),
                    "my_vote": {
                        "verdict": "vrai" if my_vote_row["verdict"] else "faux",
                        "mechanism_id": my_vote_row["mechanism_id"],
                    }
                    if my_vote_row
                    else None,
                }
                if subphase in ("DEFENSE", "REBUTTAL", "SCORING"):
                    teams_by_id = {t["id"]: t for t in public_teams}
                    blue_data["author_team_id"] = bp["author_team_id"]
                    blue_data["author_team_name"] = teams_by_id[bp["author_team_id"]][
                        "display_name"
                    ]
                    blue_data["rebuttal_team_id"] = bp["rebuttal_team_id"]
                    blue_data["rebuttal_team_name"] = teams_by_id[bp["rebuttal_team_id"]][
                        "display_name"
                    ]
                payload["blue_team"] = blue_data
            else:
                payload["blue_team"] = {
                    "subphase": subphase,
                    "post_index": 0,
                    "total_posts": 0,
                    "post": None,
                }

        elif phase == "GRAND_REVEAL":
            step = state["reveal_step"]
            rev_player = {"step": step}
            if step == 3:
                results = compute_full_results(conn, state)
                my_standing = next(
                    (s for s in results["standings"] if s["team_id"] == team_id),
                    None,
                )
                rev_player["my_standing"] = my_standing
                rev_player["standings"] = results["active_standings"]
                rev_player["distinctions"] = results["distinctions"]
            payload["reveal"] = rev_player

        return jsonify(payload)

    # ------------------------------------------------------------------
    # Player Action Endpoints
    # ------------------------------------------------------------------
    def verify_team_token(team_row, provided_token):
        stored = team_row["client_token"]
        if not stored:
            return True
        return bool(provided_token and hmac.compare_digest(str(stored), str(provided_token)))

    @app.route("/api/lobby/join", methods=["POST"])
    def api_lobby_join():
        data = request.get_json(silent=True) or {}
        team_id = data.get("team_id")
        if team_id not in (1, 2, 3, 4):
            return jsonify({"error": "Créneau d'équipe invalide (1 à 4)."}), 400

        name = (data.get("name") or "").strip()[:50]
        raw_members = data.get("members_list") if "members_list" in data else data.get("members")
        members_list = parse_members_list(raw_members)
        provided_token = (data.get("client_token") or "").strip()[:80]

        conn = get_db()
        conn.execute("BEGIN IMMEDIATE")
        try:
            team_row = conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
            if team_row["joined"] and team_row["client_token"] is None and not name:
                name = team_row["name"]
                if not members_list:
                    members_list = parse_members_list(team_row["members"])

            if not name:
                conn.rollback()
                return jsonify({"error": "Veuillez saisir le nom de votre équipe."}), 400
            if not members_list:
                conn.rollback()
                return jsonify({"error": "Ajoutez au moins un prénom / nom de joueur."}), 400

            if (
                team_row["joined"]
                and team_row["client_token"]
                and team_row["client_token"] != provided_token
            ):
                conn.rollback()
                return (
                    jsonify(
                        {
                            "error": "Ce créneau est déjà occupé par un autre téléphone."
                        }
                    ),
                    409,
                )

            token = provided_token or secrets.token_urlsafe(24)
            conn.execute(
                """
                UPDATE teams
                SET name = ?, members = ?, joined = 1, client_token = ?
                WHERE id = ?
                """,
                (name, json.dumps(members_list, ensure_ascii=False), token, team_id),
            )
            conn.commit()
            return jsonify(
                {
                    "ok": True,
                    "team_id": team_id,
                    "client_token": token,
                    "members_list": members_list,
                }
            )
        except Exception:
            if conn.in_transaction:
                conn.rollback()
            raise

    @app.route("/api/icebreaker/vote", methods=["POST"])
    def api_icebreaker_vote():
        data = request.get_json(silent=True) or {}
        team_id = data.get("team_id")
        token = (data.get("client_token") or request.headers.get("X-Team-Token") or "").strip()
        raw_vote = str(data.get("vote") or "").strip().lower()

        if team_id not in (1, 2, 3, 4):
            return jsonify({"error": "Équipe invalide."}), 400
        if raw_vote not in ("vrai", "faux"):
            return jsonify({"error": "Vote invalide (Vrai ou Faux attendu)."}), 400

        conn = get_db()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
        if state["phase"] != "ICEBREAKER":
            return jsonify({"error": "Le vote du brise-glace n'est pas ouvert."}), 403

        team_row = conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
        if not verify_team_token(team_row, token):
            return jsonify({"error": "Jeton d'équipe non reconnu."}), 403

        vote_int = 1 if raw_vote == "vrai" else 0
        now_ts = time.time()
        conn.execute(
            """
            INSERT INTO icebreaker_votes (question_idx, team_id, vote, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(question_idx, team_id) DO UPDATE SET
                vote = excluded.vote,
                updated_at = excluded.updated_at
            """,
            (state["icebreaker_index"], team_id, vote_int, now_ts),
        )
        conn.commit()
        return jsonify({"ok": True, "vote": raw_vote})

    @app.route("/api/red/submit", methods=["POST"])
    def api_red_submit():
        data = request.get_json(silent=True) or {}
        team_id = data.get("team_id")
        card_number = data.get("card_number")
        token = (data.get("client_token") or request.headers.get("X-Team-Token") or "").strip()

        title = (data.get("title") or "").strip()[:180]
        body = (data.get("body") or "").strip()[:800]
        source = (data.get("source") or "").strip()[:180]

        if team_id not in (1, 2, 3, 4):
            return jsonify({"error": "Équipe invalide."}), 400
        if not title or not body or not source:
            return jsonify({"error": "Veuillez remplir le titre, le texte et la source."}), 400

        conn = get_db()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
        if state["phase"] != "RED_TEAM":
            return jsonify({"error": "La phase Red Team est terminée."}), 403

        team_row = conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
        if not verify_team_token(team_row, token):
            return jsonify({"error": "Jeton d'équipe non reconnu."}), 403

        card_row = conn.execute(
            "SELECT card_number, team_id FROM red_cards WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not card_row or card_row["team_id"] != team_id:
            return jsonify({"error": "Cette carte n'appartient pas à votre équipe."}), 403

        now_ts = time.time()
        conn.execute(
            """
            UPDATE red_submissions
            SET title = ?, body = ?, source = ?, submitted = 1, is_autofilled = 0, updated_at = ?
            WHERE card_number = ?
            """,
            (title, body, source, now_ts, card_number),
        )
        conn.commit()
        return jsonify({"ok": True, "card_number": card_number})

    @app.route("/api/blue/vote", methods=["POST"])
    def api_blue_vote():
        data = request.get_json(silent=True) or {}
        team_id = data.get("team_id")
        token = (data.get("client_token") or request.headers.get("X-Team-Token") or "").strip()
        verdict_str = str(data.get("verdict") or "").strip().lower()
        mechanism_id = (data.get("mechanism_id") or "").strip() or None

        if team_id not in (1, 2, 3, 4):
            return jsonify({"error": "Équipe invalide."}), 400
        if verdict_str not in ("vrai", "faux"):
            return jsonify({"error": "Veuillez voter Vrai ou Faux."}), 400

        conn = get_db()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
        if state["phase"] != "BLUE_TEAM" or state["blue_subphase"] != "VOTING":
            return jsonify({"error": "Les votes sont verrouillés pour ce passage."}), 403

        team_row = conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
        if not verify_team_token(team_row, token):
            return jsonify({"error": "Jeton d'équipe non reconnu."}), 403

        bp = conn.execute(
            "SELECT * FROM blue_posts WHERE passage_order = ?",
            (state["blue_post_index"],),
        ).fetchone()
        if not bp:
            return jsonify({"error": "Aucun post actif."}), 404

        if bp["author_team_id"] == team_id:
            return jsonify({"error": "Vous ne pouvez pas voter sur votre propre info."}), 403

        if verdict_str == "faux":
            valid_mechs = {m["id"] for m in fetch_mechanisms_list(conn)}
            if mechanism_id not in valid_mechs:
                return jsonify({"error": "Veuillez sélectionner un mécanisme de la boîte à outils."}), 400
        else:
            mechanism_id = None

        verdict_int = 1 if verdict_str == "vrai" else 0
        now_ts = time.time()
        conn.execute(
            """
            INSERT INTO blue_votes (post_id, team_id, verdict, mechanism_id, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(post_id, team_id) DO UPDATE SET
                verdict = excluded.verdict,
                mechanism_id = excluded.mechanism_id,
                updated_at = excluded.updated_at
            """,
            (bp["id"], team_id, verdict_int, mechanism_id, now_ts),
        )
        conn.commit()
        return jsonify({"ok": True, "verdict": verdict_str, "mechanism_id": mechanism_id})

    # ------------------------------------------------------------------
    # Presenter Endpoints
    # ------------------------------------------------------------------
    @app.route("/api/presenter/auth", methods=["POST"])
    def api_presenter_auth():
        data = request.get_json(silent=True) or {}
        pin = str(data.get("pin") or "").strip()
        if hmac.compare_digest(pin, str(get_presenter_pin())):
            session["is_presenter"] = True
            return jsonify({"ok": True})
        return jsonify({"error": "Code PIN incorrect."}), 401

    @app.route("/api/presenter/logout", methods=["POST"])
    def api_presenter_logout():
        session.clear()
        return jsonify({"ok": True})

    @app.route("/api/presenter/team", methods=["POST"])
    @require_presenter
    def api_presenter_team():
        data = request.get_json(silent=True) or {}
        team_id = data.get("team_id")
        action = data.get("action")
        if team_id not in (1, 2, 3, 4):
            return jsonify({"error": "Équipe invalide."}), 400

        conn = get_db()
        if action == "update":
            name = (data.get("name") or "").strip()[:50]
            raw_members = data.get("members_list") if "members_list" in data else data.get("members")
            members_list = parse_members_list(raw_members)
            joined = 1 if name else 0
            conn.execute(
                "UPDATE teams SET name = ?, members = ?, joined = ? WHERE id = ?",
                (name, json.dumps(members_list, ensure_ascii=False), joined, team_id),
            )
        elif action == "release_device":
            conn.execute("UPDATE teams SET client_token = NULL WHERE id = ?", (team_id,))
        elif action == "clear":
            conn.execute(
                "UPDATE teams SET name = '', members = '[]', joined = 0, client_token = NULL WHERE id = ?",
                (team_id,),
            )
        else:
            return jsonify({"error": "Action inconnue."}), 400

        conn.commit()
        return jsonify({"ok": True})

    def transition_to_phase(conn, target_phase, transition_to=None, transition_label=None):
        now_ts = time.time()
        if target_phase not in PHASES:
            raise ValueError("Phase invalide.")

        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()

        if target_phase == "TRANSITION":
            cur_phase = state["phase"]
            default_next = {
                "LOBBY": "ICEBREAKER",
                "ICEBREAKER": "RED_TEAM",
                "RED_TEAM": "BLUE_TEAM",
                "BLUE_TEAM": "GRAND_REVEAL",
                "GRAND_REVEAL": "GRAND_REVEAL",
                "TRANSITION": state["transition_to"] or "ICEBREAKER",
            }
            next_p = (transition_to or default_next.get(cur_phase, "ICEBREAKER")).strip().upper()
            if next_p not in ("LOBBY", "ICEBREAKER", "RED_TEAM", "BLUE_TEAM", "GRAND_REVEAL"):
                next_p = "ICEBREAKER"
            lbl = (
                transition_label
                if transition_label is not None
                else TRANSITION_DEFAULT_LABELS.get(next_p, "")
            )
            conn.execute(
                """
                UPDATE workshop_state
                SET phase = 'TRANSITION', transition_to = ?, transition_label = ?, updated_at = ?
                WHERE id = 1
                """,
                (next_p, lbl.strip()[:160], now_ts),
            )
            set_timer_on_conn(conn, 0, auto_start=False, now_ts=now_ts)

        elif target_phase == "LOBBY":
            conn.execute(
                "UPDATE workshop_state SET phase = 'LOBBY', updated_at = ? WHERE id = 1",
                (now_ts,),
            )
            set_timer_on_conn(conn, 0, auto_start=False, now_ts=now_ts)

        elif target_phase == "ICEBREAKER":
            conn.execute(
                "UPDATE workshop_state SET phase = 'ICEBREAKER', updated_at = ? WHERE id = 1",
                (now_ts,),
            )
            set_timer_on_conn(conn, 0, auto_start=False, now_ts=now_ts)

        elif target_phase == "RED_TEAM":
            durations = get_durations_map(conn)
            conn.execute(
                "UPDATE workshop_state SET phase = 'RED_TEAM', updated_at = ? WHERE id = 1",
                (now_ts,),
            )
            set_timer_on_conn(conn, durations["RED_TEAM"], auto_start=True, now_ts=now_ts)

        elif target_phase == "BLUE_TEAM":
            # Non-blocking: missing posts and their associated team true info are simply ignored
            durations = get_durations_map(conn)
            generate_shuffled_blue_deck(conn, force_regenerate=False)
            total_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
            conn.execute(
                """
                UPDATE workshop_state
                SET phase = 'BLUE_TEAM', blue_subphase = 'VOTING', updated_at = ?
                WHERE id = 1
                """,
                (now_ts,),
            )
            if total_posts > 0:
                set_timer_on_conn(conn, durations["VOTING"], auto_start=True, now_ts=now_ts)
            else:
                set_timer_on_conn(conn, 0, auto_start=False, now_ts=now_ts)

        elif target_phase == "GRAND_REVEAL":
            existing_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
            if existing_posts == 0:
                generate_shuffled_blue_deck(conn, force_regenerate=False)
            conn.execute(
                """
                UPDATE workshop_state
                SET phase = 'GRAND_REVEAL', reveal_step = 1, updated_at = ?
                WHERE id = 1
                """,
                (now_ts,),
            )
            set_timer_on_conn(conn, 0, auto_start=False, now_ts=now_ts)

        return True, None

    @app.route("/api/presenter/phase", methods=["POST"])
    @require_presenter
    def api_presenter_phase():
        data = request.get_json(silent=True) or {}
        target_phase = (data.get("phase") or "").strip().upper()
        transition_to = data.get("transition_to")
        transition_label = data.get("transition_label")
        if target_phase not in PHASES:
            return jsonify({"error": "Phase invalide."}), 400

        conn = get_db()
        conn.execute("BEGIN IMMEDIATE")
        try:
            ok, err = transition_to_phase(
                conn,
                target_phase,
                transition_to=transition_to,
                transition_label=transition_label,
            )
            if not ok:
                conn.rollback()
                return jsonify({"error": err}), 400
            conn.commit()
            return jsonify({"ok": True, "phase": target_phase})
        except Exception:
            if conn.in_transaction:
                conn.rollback()
            raise

    @app.route("/api/presenter/transition", methods=["POST"])
    @require_presenter
    def api_presenter_transition():
        data = request.get_json(silent=True) or {}
        conn = get_db()
        now_ts = time.time()
        to_phase = (data.get("transition_to") or "").strip().upper()
        label = data.get("transition_label")
        if to_phase and to_phase in ("LOBBY", "ICEBREAKER", "RED_TEAM", "BLUE_TEAM", "GRAND_REVEAL"):
            conn.execute(
                "UPDATE workshop_state SET transition_to = ?, updated_at = ? WHERE id = 1",
                (to_phase, now_ts),
            )
            if label is None:
                label = TRANSITION_DEFAULT_LABELS.get(to_phase, "")
        if label is not None:
            conn.execute(
                "UPDATE workshop_state SET transition_label = ?, updated_at = ? WHERE id = 1",
                (str(label).strip()[:160], now_ts),
            )
        conn.commit()
        return jsonify({"ok": True})

    @app.route("/api/presenter/icebreaker", methods=["POST"])
    @require_presenter
    def api_presenter_icebreaker():
        data = request.get_json(silent=True) or {}
        conn = get_db()
        now_ts = time.time()
        if "index" in data:
            idx = int(data["index"])
            ib_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM icebreaker_questions").fetchone()["cnt"]
            if idx < 0 or idx >= ib_cnt:
                return jsonify({"error": f"Affirmation invalide (0 à {max(0, ib_cnt - 1)})."}), 400
            conn.execute(
                """
                UPDATE workshop_state
                SET icebreaker_index = ?, icebreaker_show_votes = 0, updated_at = ?
                WHERE id = 1
                """,
                (idx, now_ts),
            )
        conn.commit()
        return jsonify({"ok": True})

    @app.route("/api/presenter/red/edit", methods=["POST"])
    @require_presenter
    def api_presenter_red_edit():
        data = request.get_json(silent=True) or {}
        card_number = data.get("card_number")
        title = (data.get("title") or "").strip()[:180]
        body = (data.get("body") or "").strip()[:800]
        source = (data.get("source") or "").strip()[:180]

        if not title or not body or not source:
            return jsonify({"error": "Titre, texte et source sont requis."}), 400

        conn = get_db()
        card = conn.execute(
            "SELECT card_number FROM red_cards WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not card:
            return jsonify({"error": "Carte introuvable."}), 404

        now_ts = time.time()
        conn.execute(
            """
            UPDATE red_submissions
            SET title = ?, body = ?, source = ?, submitted = 1, updated_at = ?
            WHERE card_number = ?
            """,
            (title, body, source, now_ts, card_number),
        )
        conn.execute(
            """
            UPDATE blue_posts
            SET title = ?, body = ?, source = ?
            WHERE card_number = ? AND is_true = 0
            """,
            (title, body, source, card_number),
        )
        conn.commit()
        return jsonify({"ok": True})

    @app.route("/api/presenter/blue/control", methods=["POST"])
    @require_presenter
    def api_presenter_blue_control():
        data = request.get_json(silent=True) or {}
        action = data.get("action")
        conn = get_db()
        now_ts = time.time()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
        p_idx = state["blue_post_index"]

        if action == "set_subphase":
            subphase = (data.get("subphase") or "").strip().upper()
            if subphase not in BLUE_SUBPHASES:
                return jsonify({"error": "Sous-phase invalide."}), 400
            durations = get_durations_map(conn)
            conn.execute(
                "UPDATE workshop_state SET blue_subphase = ?, updated_at = ? WHERE id = 1",
                (subphase, now_ts),
            )
            set_timer_on_conn(conn, durations[subphase], auto_start=True, now_ts=now_ts)

        elif action == "next_post":
            total_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
            if p_idx + 1 < total_posts:
                durations = get_durations_map(conn)
                conn.execute(
                    """
                    UPDATE workshop_state
                    SET blue_post_index = ?, blue_subphase = 'VOTING', updated_at = ?
                    WHERE id = 1
                    """,
                    (p_idx + 1, now_ts),
                )
                set_timer_on_conn(conn, durations["VOTING"], auto_start=True, now_ts=now_ts)
            else:
                transition_to_phase(conn, "TRANSITION", transition_to="GRAND_REVEAL")

        elif action == "goto_post":
            target_idx = int(data.get("post_index", 0))
            total_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
            if 0 <= target_idx < total_posts:
                durations = get_durations_map(conn)
                conn.execute(
                    """
                    UPDATE workshop_state
                    SET blue_post_index = ?, blue_subphase = 'VOTING', updated_at = ?
                    WHERE id = 1
                    """,
                    (target_idx, now_ts),
                )
                set_timer_on_conn(conn, durations["VOTING"], auto_start=True, now_ts=now_ts)
            else:
                return jsonify({"error": "Index de passage invalide."}), 400

        elif action == "set_rebuttal_team":
            rebuttal_team_id = data.get("rebuttal_team_id")
            if rebuttal_team_id not in (1, 2, 3, 4):
                return jsonify({"error": "Équipe invalide."}), 400
            bp = conn.execute(
                "SELECT id, author_team_id FROM blue_posts WHERE passage_order = ?",
                (p_idx,),
            ).fetchone()
            if not bp:
                return jsonify({"error": "Aucun post actif."}), 404
            if bp["author_team_id"] == rebuttal_team_id:
                return jsonify({"error": "L'équipe Défense ne peut pas être en Contre-attaque."}), 400
            conn.execute(
                "UPDATE blue_posts SET rebuttal_team_id = ? WHERE id = ?",
                (rebuttal_team_id, bp["id"]),
            )

        elif action == "toggle_bonus":
            bonus_type = data.get("bonus_type")
            bp = conn.execute(
                "SELECT id, defense_bonus, rebuttal_bonus FROM blue_posts WHERE passage_order = ?",
                (p_idx,),
            ).fetchone()
            if not bp:
                return jsonify({"error": "Aucun post actif."}), 404
            if bonus_type == "defense":
                new_val = 0 if bp["defense_bonus"] > 0 else 2
                conn.execute(
                    "UPDATE blue_posts SET defense_bonus = ? WHERE id = ?",
                    (new_val, bp["id"]),
                )
            elif bonus_type == "rebuttal":
                new_val = 0 if bp["rebuttal_bonus"] > 0 else 3
                conn.execute(
                    "UPDATE blue_posts SET rebuttal_bonus = ? WHERE id = ?",
                    (new_val, bp["id"]),
                )
            else:
                return jsonify({"error": "Type de bonus inconnu."}), 400

        elif action == "edit_post":
            title = (data.get("title") or "").strip()[:180]
            body = (data.get("body") or "").strip()[:800]
            source = (data.get("source") or "").strip()[:180]
            if not title or not body or not source:
                return jsonify({"error": "Titre, texte et source requis."}), 400
            conn.execute(
                "UPDATE blue_posts SET title = ?, body = ?, source = ? WHERE passage_order = ?",
                (title, body, source, p_idx),
            )

        else:
            return jsonify({"error": "Action Blue Team inconnue."}), 400

        conn.commit()
        return jsonify({"ok": True})

    @app.route("/api/presenter/reveal", methods=["POST"])
    @require_presenter
    def api_presenter_reveal():
        data = request.get_json(silent=True) or {}
        conn = get_db()
        now_ts = time.time()
        if "step" in data:
            step = int(data["step"])
            if step not in (1, 2, 3):
                return jsonify({"error": "Étape Reveal invalide (1 à 3)."}), 400
            conn.execute(
                "UPDATE workshop_state SET reveal_step = ?, updated_at = ? WHERE id = 1",
                (step, now_ts),
            )
        if "best_bluff_override" in data:
            val = data["best_bluff_override"]
            val = int(val) if val in (1, 2, 3, 4, "1", "2", "3", "4") else None
            conn.execute(
                "UPDATE workshop_state SET best_bluff_override = ?, updated_at = ? WHERE id = 1",
                (val, now_ts),
            )
        if "best_rebuttal_override" in data:
            val = data["best_rebuttal_override"]
            val = int(val) if val in (1, 2, 3, 4, "1", "2", "3", "4") else None
            conn.execute(
                "UPDATE workshop_state SET best_rebuttal_override = ?, updated_at = ? WHERE id = 1",
                (val, now_ts),
            )
        conn.commit()
        return jsonify({"ok": True})

    @app.route("/api/presenter/timer", methods=["POST"])
    @require_presenter
    def api_presenter_timer():
        data = request.get_json(silent=True) or {}
        action = data.get("action")
        conn = get_db()
        now_ts = time.time()
        state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()

        if action == "start":
            if state["timer_running"]:
                return jsonify({"ok": True})
            rem = float(state["timer_remaining_sec"] or 0.0)
            if rem <= 0:
                durations = get_durations_map(conn)
                phase = state["phase"]
                if phase == "RED_TEAM":
                    rem = durations["RED_TEAM"]
                elif phase == "BLUE_TEAM":
                    rem = durations.get(state["blue_subphase"], 60)
                else:
                    rem = 60
                dur = rem
            else:
                dur = max(float(state["timer_duration_sec"] or 0.0), rem)
            conn.execute(
                """
                UPDATE workshop_state
                SET timer_running = 1, timer_end_ts = ?, timer_remaining_sec = ?,
                    timer_duration_sec = ?, updated_at = ?
                WHERE id = 1
                """,
                (now_ts + rem, rem, dur, now_ts),
            )

        elif action == "pause":
            if state["timer_running"] and state["timer_end_ts"] is not None:
                rem = max(0.0, float(state["timer_end_ts"]) - now_ts)
            else:
                rem = max(0.0, float(state["timer_remaining_sec"] or 0.0))
            conn.execute(
                """
                UPDATE workshop_state
                SET timer_running = 0, timer_end_ts = NULL, timer_remaining_sec = ?, updated_at = ?
                WHERE id = 1
                """,
                (rem, now_ts),
            )

        elif action == "reset":
            custom_dur = data.get("duration_sec")
            if custom_dur is not None:
                dur = max(0.0, float(custom_dur))
            else:
                durations = get_durations_map(conn)
                phase = state["phase"]
                if phase == "RED_TEAM":
                    dur = durations["RED_TEAM"]
                elif phase == "BLUE_TEAM":
                    dur = durations.get(state["blue_subphase"], 60)
                else:
                    dur = float(state["timer_duration_sec"] or 60)
            auto_start = bool(data.get("auto_start", False))
            set_timer_on_conn(conn, dur, auto_start=auto_start, now_ts=now_ts)

        else:
            return jsonify({"error": "Action chrono inconnue."}), 400

        conn.commit()
        return jsonify({"ok": True})

    # ------------------------------------------------------------------
    # Presenter Test Tools (« Outils de test »)
    # ------------------------------------------------------------------
    @app.route("/api/presenter/test", methods=["POST"])
    @require_presenter
    def api_presenter_test():
        data = request.get_json(silent=True) or {}
        action = data.get("action")
        conn = get_db()
        now_ts = time.time()

        if action == "finish_timer_5s":
            state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
            dur = max(float(state["timer_duration_sec"] or 0.0), 5.0)
            conn.execute(
                """
                UPDATE workshop_state
                SET timer_running = 1, timer_end_ts = ?, timer_remaining_sec = 5.0,
                    timer_duration_sec = ?, updated_at = ?
                WHERE id = 1
                """,
                (now_ts + 5.0, dur, now_ts),
            )
            conn.commit()
            return jsonify({"ok": True, "message": "Chrono ramené à 5 secondes."})

        if action == "autofill_posts":
            conn.execute("BEGIN IMMEDIATE")
            try:
                filled = autofill_missing_red_posts(conn, ensure_team_names=True)
                state = conn.execute("SELECT phase FROM workshop_state WHERE id = 1").fetchone()
                if state["phase"] == "BLUE_TEAM":
                    durations = get_durations_map(conn)
                    generate_shuffled_blue_deck(conn, force_regenerate=False)
                    total_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
                    if total_posts > 0 and not conn.execute("SELECT timer_running FROM workshop_state WHERE id = 1").fetchone()["timer_running"]:
                        set_timer_on_conn(conn, durations["VOTING"], auto_start=True, now_ts=now_ts)
                conn.commit()
                return jsonify({"ok": True, "filled": filled})
            except Exception:
                if conn.in_transaction:
                    conn.rollback()
                raise

        if action == "skip_step":
            conn.execute("BEGIN IMMEDIATE")
            try:
                state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
                phase = state["phase"]

                if phase == "LOBBY":
                    transition_to_phase(conn, "TRANSITION", transition_to="ICEBREAKER")

                elif phase == "TRANSITION":
                    transition_to_phase(conn, state["transition_to"] or "ICEBREAKER")

                elif phase == "ICEBREAKER":
                    idx = state["icebreaker_index"]
                    ib_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM icebreaker_questions").fetchone()["cnt"]
                    if idx + 1 < ib_cnt:
                        conn.execute(
                            """
                            UPDATE workshop_state
                            SET icebreaker_index = ?, icebreaker_show_votes = 0, updated_at = ?
                            WHERE id = 1
                            """,
                            (idx + 1, now_ts),
                        )
                    else:
                        transition_to_phase(conn, "TRANSITION", transition_to="RED_TEAM")

                elif phase == "RED_TEAM":
                    transition_to_phase(conn, "TRANSITION", transition_to="BLUE_TEAM")

                elif phase == "BLUE_TEAM":
                    total_posts = conn.execute("SELECT COUNT(*) AS cnt FROM blue_posts").fetchone()["cnt"]
                    if total_posts == 0:
                        transition_to_phase(conn, "TRANSITION", transition_to="GRAND_REVEAL")
                    else:
                        durations = get_durations_map(conn)
                        sub = state["blue_subphase"]
                        sub_order = list(BLUE_SUBPHASES)
                        cur_i = sub_order.index(sub) if sub in sub_order else 0
                        if cur_i + 1 < len(sub_order):
                            next_sub = sub_order[cur_i + 1]
                            conn.execute(
                                "UPDATE workshop_state SET blue_subphase = ?, updated_at = ? WHERE id = 1",
                                (next_sub, now_ts),
                            )
                            set_timer_on_conn(
                                conn, durations[next_sub], auto_start=True, now_ts=now_ts
                            )
                        else:
                            p_idx = state["blue_post_index"]
                            if p_idx + 1 < total_posts:
                                conn.execute(
                                    """
                                    UPDATE workshop_state
                                    SET blue_post_index = ?, blue_subphase = 'VOTING', updated_at = ?
                                    WHERE id = 1
                                    """,
                                    (p_idx + 1, now_ts),
                                )
                                set_timer_on_conn(
                                    conn, durations["VOTING"], auto_start=True, now_ts=now_ts
                                )
                            else:
                                transition_to_phase(conn, "TRANSITION", transition_to="GRAND_REVEAL")

                elif phase == "GRAND_REVEAL":
                    step = state["reveal_step"]
                    if step < 3:
                        conn.execute(
                            "UPDATE workshop_state SET reveal_step = ?, updated_at = ? WHERE id = 1",
                            (step + 1, now_ts),
                        )

                conn.commit()
                return jsonify({"ok": True})
            except Exception:
                if conn.in_transaction:
                    conn.rollback()
                raise

        if action == "simulate_votes":
            state = conn.execute("SELECT * FROM workshop_state WHERE id = 1").fetchone()
            phase = state["phase"]
            mechs = [m["id"] for m in fetch_mechanisms_list(conn)]
            if phase == "ICEBREAKER":
                q_idx = state["icebreaker_index"]
                for tid in (1, 2, 3, 4):
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO icebreaker_votes (question_idx, team_id, vote, updated_at)
                        VALUES (?, ?, ?, ?)
                        """,
                        (q_idx, tid, random.choice([0, 1]), now_ts),
                    )
                conn.commit()
                return jsonify({"ok": True})
            elif phase == "BLUE_TEAM":
                bp = conn.execute(
                    "SELECT * FROM blue_posts WHERE passage_order = ?",
                    (state["blue_post_index"],),
                ).fetchone()
                if bp:
                    active_ids = get_active_blue_team_ids(conn)
                    for tid in active_ids:
                        if tid == bp["author_team_id"]:
                            continue
                        verdict = random.choice([0, 1])
                        mech = None
                        if verdict == 0:
                            if bp["target_mechanism_id"] and random.random() < 0.55:
                                mech = bp["target_mechanism_id"]
                            else:
                                mech = random.choice(mechs)
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO blue_votes (post_id, team_id, verdict, mechanism_id, updated_at)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            (bp["id"], tid, verdict, mech, now_ts),
                        )
                    conn.commit()
                return jsonify({"ok": True})
            return jsonify({"ok": True})

        if action == "reset_session":
            reset_session_db(conn)
            return jsonify({"ok": True})

        return jsonify({"error": "Outil de test inconnu."}), 400

    # ------------------------------------------------------------------
    # JSON Pedagogical Data Viewer & Editor (data/workshop_data.json)
    # ------------------------------------------------------------------
    def validate_and_normalize_workshop_data(payload):
        if not isinstance(payload, dict):
            return None, "Le contenu JSON doit être un objet racine."

        ws = payload.get("workshop")
        ib = payload.get("icebreaker")
        mechs = payload.get("mechanisms")
        cards = payload.get("red_cards")
        trues = payload.get("true_infos")

        if not isinstance(ws, dict):
            return None, "Section 'workshop' invalide."
        ds = ws.get("durations_sec") or {}
        if not isinstance(ds, dict):
            return None, "Section 'workshop.durations_sec' invalide."

        norm_ds = {}
        for k, fallback in (
            ("red_team", 1800),
            ("blue_voting", 60),
            ("blue_defense", 30),
            ("blue_rebuttal", 45),
            ("blue_scoring", 45),
        ):
            try:
                val = int(ds.get(k, fallback))
            except (TypeError, ValueError):
                return None, f"Durée invalide pour '{k}'."
            if val < 5 or val > 7200:
                return None, f"La durée '{k}' doit être entre 5 s et 7200 s."
            norm_ds[k] = val

        norm_ws = {
            "title": str(ws.get("title") or "").strip()[:160],
            "edition": str(ws.get("edition") or "").strip()[:40],
            "short_url": str(ws.get("short_url") or "").strip()[:100],
            "durations_sec": norm_ds,
        }
        if not norm_ws["title"]:
            return None, "Le titre de l'atelier est requis."

        if not isinstance(ib, list) or len(ib) == 0:
            return None, "Il faut au moins 1 affirmation dans 'icebreaker'."
        norm_ib = []
        for idx, q in enumerate(ib):
            if not isinstance(q, dict):
                return None, f"Affirmation #{idx + 1} invalide."
            stmt = str(q.get("statement") or "").strip()
            if not stmt:
                return None, f"L'énoncé de l'affirmation #{idx + 1} est vide."
            norm_ib.append(
                {
                    "code": str(q.get("code") or f"#{idx + 1}").strip()[:16],
                    "statement": stmt,
                    "verdict": bool(q.get("verdict")),
                    "explanation": str(q.get("explanation") or "").strip(),
                }
            )

        if not isinstance(mechs, list) or len(mechs) == 0:
            return None, "Il faut au moins 1 mécanisme dans 'mechanisms'."
        norm_mechs = []
        mech_ids = set()
        for idx, m in enumerate(mechs):
            if not isinstance(m, dict):
                return None, f"Mécanisme #{idx + 1} invalide."
            mid = str(m.get("id") or "").strip()
            mlbl = str(m.get("label") or "").strip()
            if not mid or not mlbl:
                return None, f"Le mécanisme #{idx + 1} doit avoir un id et un label."
            if mid in mech_ids:
                return None, f"Identifiant de mécanisme en doublon : '{mid}'."
            mech_ids.add(mid)
            norm_mechs.append({"id": mid, "label": mlbl})

        if not isinstance(cards, list) or len(cards) == 0:
            return None, "La liste 'red_cards' est vide ou invalide."
        norm_cards = []
        seen_card_nums = set()
        for idx, c in enumerate(cards):
            if not isinstance(c, dict):
                return None, f"Carte Red Team #{idx + 1} invalide."
            try:
                cnum = int(c.get("card_number"))
                tid = int(c.get("team_id"))
                sord = int(c.get("sort_order", 1))
            except (TypeError, ValueError):
                return None, f"Numéro de carte ou d'équipe invalide à l'index {idx}."
            if tid not in (1, 2, 3, 4):
                return None, f"Carte #{cnum} : team_id doit être entre 1 et 4."
            if cnum in seen_card_nums:
                return None, f"Numéro de carte en doublon : #{cnum}."
            seen_card_nums.add(cnum)
            tmech = str(c.get("target_mechanism_id") or "").strip()
            if tmech not in mech_ids:
                return None, f"Carte #{cnum} : mécanisme cible inconnu '{tmech}'."
            sp = c.get("sample_post") or {}
            if not isinstance(sp, dict):
                return None, f"Carte #{cnum} : sample_post invalide."
            raw_facts = parse_raw_facts(c.get("raw_facts"))
            norm_cards.append(
                {
                    "card_number": cnum,
                    "team_id": tid,
                    "sort_order": sord,
                    "theme": str(c.get("theme") or "").strip(),
                    "constraint_1": str(c.get("constraint_1") or "").strip(),
                    "constraint_2": str(c.get("constraint_2") or "").strip(),
                    "hint": str(c.get("hint") or "").strip(),
                    "raw_facts": raw_facts,
                    "target_mechanism_id": tmech,
                    "sample_post": {
                        "title": str(sp.get("title") or "").strip(),
                        "body": str(sp.get("body") or "").strip(),
                        "source": str(sp.get("source") or "").strip(),
                    },
                }
            )

        if not isinstance(trues, list) or len(trues) == 0:
            return None, "La liste 'true_infos' est vide ou invalide."
        norm_trues = []
        seen_true_teams = set()
        for idx, ti in enumerate(trues):
            if not isinstance(ti, dict):
                return None, f"Vraie info #{idx + 1} invalide."
            try:
                tid = int(ti.get("team_id"))
            except (TypeError, ValueError):
                return None, f"Vraie info #{idx + 1} : team_id invalide."
            if tid not in (1, 2, 3, 4) or tid in seen_true_teams:
                return None, f"Vraie info : team_id invalide ou en doublon ({tid})."
            seen_true_teams.add(tid)
            title = str(ti.get("title") or "").strip()
            body = str(ti.get("body") or "").strip()
            source = str(ti.get("source") or "").strip()
            if not title or not body or not source:
                return None, f"Vraie info Équipe {tid} : titre, texte et source sont requis."
            norm_trues.append(
                {
                    "team_id": tid,
                    "title": title,
                    "body": body,
                    "source": source,
                }
            )

        return {
            "workshop": norm_ws,
            "icebreaker": norm_ib,
            "mechanisms": norm_mechs,
            "red_cards": norm_cards,
            "true_infos": norm_trues,
        }, None

    @app.route("/api/presenter/data", methods=["GET", "POST"])
    @require_presenter
    def api_presenter_data():
        if request.method == "GET":
            return jsonify({"ok": True, "data": load_workshop_json()})

        req = request.get_json(silent=True) or {}
        raw_data = req.get("data")
        reset_after = bool(req.get("reset_session", False))

        normalized, err = validate_and_normalize_workshop_data(raw_data)
        if err:
            return jsonify({"error": err}), 400

        save_workshop_json(normalized)
        conn = get_db()
        if reset_after:
            reset_session_db(conn)
        else:
            conn.execute("BEGIN IMMEDIATE")
            try:
                sync_reference_tables(conn, normalized)
                conn.commit()
            except Exception:
                if conn.in_transaction:
                    conn.rollback()
                raise

        return jsonify({"ok": True, "data": normalized, "reset_applied": reset_after})

    return app


app = create_app()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    debug = os.environ.get("FLASK_DEBUG", "1") == "1"
    app.run(host="0.0.0.0", port=port, debug=debug)
