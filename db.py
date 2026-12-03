import json
import os
import secrets
import sqlite3
import time
from flask import current_app, g

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB_PATH = os.path.join(BASE_DIR, "workshop.db")
DATA_JSON_PATH = os.path.join(BASE_DIR, "data", "workshop_data.json")


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workshop_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    phase TEXT NOT NULL DEFAULT 'LOBBY',
    transition_to TEXT NOT NULL DEFAULT 'ICEBREAKER',
    transition_label TEXT NOT NULL DEFAULT '',
    icebreaker_index INTEGER NOT NULL DEFAULT 0,
    icebreaker_show_votes INTEGER NOT NULL DEFAULT 0,
    blue_subphase TEXT NOT NULL DEFAULT 'VOTING',
    blue_post_index INTEGER NOT NULL DEFAULT 0,
    reveal_step INTEGER NOT NULL DEFAULT 1,
    timer_running INTEGER NOT NULL DEFAULT 0,
    timer_end_ts REAL,
    timer_remaining_sec REAL NOT NULL DEFAULT 0,
    timer_duration_sec REAL NOT NULL DEFAULT 0,
    best_bluff_override INTEGER,
    best_rebuttal_override INTEGER,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY,
    slot_label TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    members TEXT NOT NULL DEFAULT '[]',
    joined INTEGER NOT NULL DEFAULT 0,
    client_token TEXT
);

CREATE TABLE IF NOT EXISTS icebreaker_questions (
    idx INTEGER PRIMARY KEY,
    code TEXT NOT NULL,
    statement TEXT NOT NULL,
    verdict INTEGER NOT NULL,
    explanation TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS icebreaker_votes (
    question_idx INTEGER NOT NULL,
    team_id INTEGER NOT NULL,
    vote INTEGER NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (question_idx, team_id)
);

CREATE TABLE IF NOT EXISTS mechanisms (
    id TEXT PRIMARY KEY,
    sort_order INTEGER NOT NULL,
    label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS red_cards (
    card_number INTEGER PRIMARY KEY,
    team_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL,
    theme TEXT NOT NULL,
    constraint_1 TEXT NOT NULL,
    constraint_2 TEXT NOT NULL,
    hint TEXT NOT NULL,
    raw_facts TEXT NOT NULL DEFAULT '[]',
    target_mechanism_id TEXT NOT NULL,
    sample_title TEXT NOT NULL,
    sample_body TEXT NOT NULL,
    sample_source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS red_submissions (
    card_number INTEGER PRIMARY KEY,
    team_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    submitted INTEGER NOT NULL DEFAULT 0,
    is_autofilled INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS true_infos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    team_id INTEGER NOT NULL UNIQUE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blue_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    passage_order INTEGER NOT NULL UNIQUE,
    author_team_id INTEGER NOT NULL,
    rebuttal_team_id INTEGER NOT NULL,
    is_true INTEGER NOT NULL,
    card_number INTEGER,
    target_mechanism_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source TEXT NOT NULL,
    defense_bonus INTEGER NOT NULL DEFAULT 0,
    rebuttal_bonus INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS blue_votes (
    post_id INTEGER NOT NULL,
    team_id INTEGER NOT NULL,
    verdict INTEGER NOT NULL,
    mechanism_id TEXT,
    updated_at REAL NOT NULL,
    PRIMARY KEY (post_id, team_id)
);
"""


def get_db_path(app=None):
    target_app = app or current_app
    return target_app.config.get("DATABASE") or os.environ.get("WORKSHOP_DB_PATH") or DEFAULT_DB_PATH


def connect_db(db_path):
    conn = sqlite3.connect(db_path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def get_db():
    if "db" not in g:
        g.db = connect_db(get_db_path())
    return g.db


def close_db(_exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def load_workshop_json():
    with open(DATA_JSON_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


def save_workshop_json(data):
    tmp_path = DATA_JSON_PATH + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp_path, DATA_JSON_PATH)


def sync_reference_tables(conn, data):
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('workshop_meta', ?)",
        (json.dumps(data.get("workshop", {}), ensure_ascii=False),),
    )

    conn.execute("DELETE FROM icebreaker_questions")
    for idx, q in enumerate(data["icebreaker"]):
        conn.execute(
            """
            INSERT INTO icebreaker_questions (idx, code, statement, verdict, explanation)
            VALUES (?, ?, ?, ?, ?)
            """,
            (idx, q["code"], q["statement"], 1 if q["verdict"] else 0, q["explanation"]),
        )

    conn.execute("DELETE FROM mechanisms")
    for idx, mech in enumerate(data["mechanisms"], start=1):
        conn.execute(
            """
            INSERT INTO mechanisms (id, sort_order, label)
            VALUES (?, ?, ?)
            """,
            (mech["id"], idx, mech["label"]),
        )

    conn.execute("DELETE FROM red_cards")
    for card in data["red_cards"]:
        sample = card["sample_post"]
        raw_facts_json = json.dumps(card.get("raw_facts") or [], ensure_ascii=False)
        conn.execute(
            """
            INSERT INTO red_cards (
                card_number, team_id, sort_order, theme,
                constraint_1, constraint_2, hint, raw_facts, target_mechanism_id,
                sample_title, sample_body, sample_source
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                card["card_number"],
                card["team_id"],
                card["sort_order"],
                card["theme"],
                card["constraint_1"],
                card["constraint_2"],
                card["hint"],
                raw_facts_json,
                card["target_mechanism_id"],
                sample["title"],
                sample["body"],
                sample["source"],
            ),
        )

    conn.execute("DELETE FROM true_infos")
    for info in data["true_infos"]:
        conn.execute(
            """
            INSERT INTO true_infos (team_id, title, body, source)
            VALUES (?, ?, ?, ?)
            """,
            (info["team_id"], info["title"], info["body"], info["source"]),
        )


def _seed_static_and_initial_state(conn, data, preserve_secret=True):
    now = time.time()
    existing_secret = None
    if preserve_secret:
        row = conn.execute("SELECT value FROM meta WHERE key = 'secret_key'").fetchone()
        if row:
            existing_secret = row["value"]

    conn.execute("DELETE FROM blue_votes")
    conn.execute("DELETE FROM blue_posts")
    conn.execute("DELETE FROM red_submissions")
    conn.execute("DELETE FROM icebreaker_votes")
    conn.execute("DELETE FROM teams")
    conn.execute("DELETE FROM workshop_state")

    secret_val = existing_secret or secrets.token_hex(32)
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('secret_key', ?)",
        (secret_val,),
    )

    sync_reference_tables(conn, data)

    conn.execute(
        """
        INSERT INTO workshop_state (
            id, phase, transition_to, transition_label,
            icebreaker_index, icebreaker_show_votes,
            blue_subphase, blue_post_index, reveal_step,
            timer_running, timer_end_ts, timer_remaining_sec, timer_duration_sec,
            best_bluff_override, best_rebuttal_override, updated_at
        ) VALUES (1, 'LOBBY', 'ICEBREAKER', '', 0, 0, 'VOTING', 0, 1, 0, NULL, 0, 0, NULL, NULL, ?)
        """,
        (now,),
    )

    for team_id in range(1, 5):
        conn.execute(
            """
            INSERT INTO teams (id, slot_label, name, members, joined, client_token)
            VALUES (?, ?, '', '[]', 0, NULL)
            """,
            (team_id, f"Équipe {team_id}"),
        )

    for card in data["red_cards"]:
        conn.execute(
            """
            INSERT INTO red_submissions (
                card_number, team_id, title, body, source, submitted, is_autofilled, updated_at
            ) VALUES (?, ?, '', '', '', 0, 0, ?)
            """,
            (card["card_number"], card["team_id"], now),
        )


def _migrate_existing_schema(conn):
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(workshop_state)").fetchall()}
    if "transition_to" not in cols:
        conn.execute(
            "ALTER TABLE workshop_state ADD COLUMN transition_to TEXT NOT NULL DEFAULT 'ICEBREAKER'"
        )
    if "transition_label" not in cols:
        conn.execute(
            "ALTER TABLE workshop_state ADD COLUMN transition_label TEXT NOT NULL DEFAULT ''"
        )
    card_cols = {r["name"] for r in conn.execute("PRAGMA table_info(red_cards)").fetchall()}
    if "raw_facts" not in card_cols:
        conn.execute(
            "ALTER TABLE red_cards ADD COLUMN raw_facts TEXT NOT NULL DEFAULT '[]'"
        )


def ensure_db_initialized(app):
    db_path = get_db_path(app)
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    conn = connect_db(db_path)
    try:
        conn.executescript(SCHEMA_SQL)
        _migrate_existing_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        data = load_workshop_json()
        state_row = conn.execute("SELECT id FROM workshop_state WHERE id = 1").fetchone()
        if state_row is None:
            _seed_static_and_initial_state(conn, data, preserve_secret=True)
        else:
            sync_reference_tables(conn, data)
        conn.commit()

        secret_row = conn.execute("SELECT value FROM meta WHERE key = 'secret_key'").fetchone()
        if not app.config.get("SECRET_KEY"):
            app.config["SECRET_KEY"] = (
                os.environ.get("SECRET_KEY")
                or (secret_row["value"] if secret_row else secrets.token_hex(32))
            )
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()


def reset_session_db(conn):
    data = load_workshop_json()
    conn.execute("BEGIN IMMEDIATE")
    try:
        _seed_static_and_initial_state(conn, data, preserve_secret=True)
        conn.commit()
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
