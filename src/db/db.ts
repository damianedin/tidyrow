import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Baza wyników audytów (SQLite, jeden plik). Zaprojektowana pod 10 000+ firm bez przebudowy:
 *  - `firms` trzyma tylko pola potrzebne do audytu (bez e-maili i danych kontaktowych z LINKARO);
 *  - `audits` to pełna historia (jeden wiersz = jeden audyt, nigdy nie jest nadpisywany ani usuwany);
 *  - `audit_latest` to najnowszy wynik firmy, utrzymywany w tej samej transakcji; dashboard sortuje i filtruje
 *    wyłącznie po nim, więc zapytania nie rosną wraz z historią;
 *  - `audit_queue` to kolejka z dzierżawą (lease), odporna na przerwanie pracy w połowie.
 * Nazwy kolumn wyniku: audit_score (0–100), audit_grade, audit_date, audit_status. To jedyny komplet nazw.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE firms (
    firm_id            TEXT PRIMARY KEY,
    company_name       TEXT NOT NULL,
    website            TEXT NOT NULL,
    website_status     TEXT NOT NULL CHECK (website_status IN ('confirmed', 'probable')),
    city               TEXT,
    postcode           TEXT,
    sic_codes          TEXT NOT NULL DEFAULT '[]',
    sector             TEXT,
    source_code        TEXT NOT NULL,
    first_seen_at      TEXT NOT NULL,
    last_synced_at     TEXT NOT NULL,
    source_missing     INTEGER NOT NULL DEFAULT 0 CHECK (source_missing IN (0, 1)),
    website_changed_at TEXT
  ) STRICT;
  CREATE INDEX firms_city_idx   ON firms (city);
  CREATE INDEX firms_sector_idx ON firms (sector);
  CREATE INDEX firms_name_idx   ON firms (company_name COLLATE NOCASE);

  CREATE TABLE audits (
    audit_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    firm_id         TEXT NOT NULL REFERENCES firms (firm_id),
    company_name    TEXT NOT NULL,
    website         TEXT NOT NULL,
    audit_date      TEXT NOT NULL,
    audit_status    TEXT NOT NULL CHECK (audit_status IN ('ok', 'partial', 'blocked_robots', 'unsafe', 'unreachable', 'error')),
    audit_score     INTEGER CHECK (audit_score BETWEEN 0 AND 100),
    audit_grade     TEXT CHECK (audit_grade IN ('A', 'B', 'C', 'D', 'E', 'F')),
    scores          TEXT,
    facts           TEXT,
    signals_version INTEGER,
    scoring_version INTEGER,
    http_status     INTEGER,
    duration_ms     INTEGER,
    error           TEXT
  ) STRICT;
  CREATE INDEX audits_firm_date_idx ON audits (firm_id, audit_date DESC);

  CREATE TABLE audit_latest (
    firm_id      TEXT PRIMARY KEY REFERENCES firms (firm_id),
    audit_id     INTEGER NOT NULL REFERENCES audits (audit_id),
    audit_score  INTEGER,
    audit_grade  TEXT,
    audit_date   TEXT NOT NULL,
    audit_status TEXT NOT NULL
  ) STRICT;
  CREATE INDEX audit_latest_score_idx  ON audit_latest (audit_score);
  CREATE INDEX audit_latest_status_idx ON audit_latest (audit_status);

  CREATE TABLE audit_queue (
    firm_id      TEXT PRIMARY KEY REFERENCES firms (firm_id),
    stage        TEXT NOT NULL DEFAULT 'signals' CHECK (stage IN ('signals', 'pagespeed')),
    state        TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'failed')),
    priority     INTEGER NOT NULL DEFAULT 0,
    attempts     INTEGER NOT NULL DEFAULT 0,
    next_at      TEXT NOT NULL,
    leased_until TEXT,
    last_error   TEXT,
    audit_id     INTEGER REFERENCES audits (audit_id),
    enqueued_at  TEXT NOT NULL
  ) STRICT;
  CREATE INDEX audit_queue_ready_idx ON audit_queue (state, next_at);

  CREATE TABLE sync_runs (
    run_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed')),
    pages       INTEGER NOT NULL DEFAULT 0,
    seen        INTEGER NOT NULL DEFAULT 0,
    eligible    INTEGER NOT NULL DEFAULT 0,
    added       INTEGER NOT NULL DEFAULT 0,
    changed     INTEGER NOT NULL DEFAULT 0,
    missing     INTEGER NOT NULL DEFAULT 0,
    error       TEXT
  ) STRICT;
  `,
  // v2: oznaczenie do ręcznej weryfikacji. Nie zmienia wyniku ani audit_status.
  `
  ALTER TABLE firms ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1));
  ALTER TABLE firms ADD COLUMN review_reason TEXT;
  CREATE INDEX firms_review_idx ON firms (needs_review) WHERE needs_review = 1;
  `,
  // v3: automatyczna SUGESTIA weryfikacji (osobno od decyzji człowieka needs_review/review_reason).
  `
  ALTER TABLE firms ADD COLUMN review_suggested INTEGER NOT NULL DEFAULT 0 CHECK (review_suggested IN (0, 1));
  ALTER TABLE firms ADD COLUMN review_suggestion_reason TEXT;
  CREATE INDEX firms_review_suggested_idx ON firms (review_suggested) WHERE review_suggested = 1;
  `,
  // v4: źródło wpisu. 'linkaro' = z synchronizacji (domyślnie, także dla istniejących wierszy); 'local_verified' = lokalnie zatwierdzony wpis spoza LINKARO.
  `
  ALTER TABLE firms ADD COLUMN origin TEXT NOT NULL DEFAULT 'linkaro' CHECK (origin IN ('linkaro', 'local_verified'));
  ALTER TABLE firms ADD COLUMN local_verified_at TEXT;
  ALTER TABLE firms ADD COLUMN local_evidence TEXT;
  CREATE INDEX firms_origin_idx ON firms (origin);
  `,
  // v5: aliasy firm_id. Firma znana pod innym kluczem (np. wpis lokalny kluczowany id kandydata LINKARO) po promocji przychodzi
  // z synchronizacji z nowym id; alias kieruje ją do istniejącego wpisu, zachowując historię audytów (bez drugiej firmy i audytu).
  `
  CREATE TABLE firm_aliases (
    alias_firm_id TEXT PRIMARY KEY,
    firm_id       TEXT NOT NULL REFERENCES firms (firm_id),
    created_at    TEXT NOT NULL,
    created_by    TEXT NOT NULL,
    reason        TEXT
  ) STRICT;
  `,
  // v6: Company 360 – szkice komunikacji z klientem (stan decyzji człowieka; brak wysyłki) i sygnały Social Intent.
  // Tabele dodane obok istniejących; audyty i firmy bez zmian.
  `
  CREATE TABLE message_drafts (
    company_key  TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('claim_profile', 'website_review', 'website_build', 'proposal', 'before_after')),
    status       TEXT NOT NULL CHECK (status IN ('DRAFT', 'READY_FOR_HUMAN_REVIEW', 'APPROVED', 'REJECTED')),
    subject      TEXT,
    body_text    TEXT,
    edited       INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
    source_hash  TEXT NOT NULL,
    decided_by   TEXT,
    decided_at   TEXT,
    updated_at   TEXT NOT NULL,
    PRIMARY KEY (company_key, kind)
  ) STRICT;
  CREATE TABLE intent_signals (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    source           TEXT NOT NULL CHECK (source IN ('manual', 'facebook_group', 'reddit', 'nextdoor', 'x', 'instagram', 'other')),
    url              TEXT,
    text             TEXT NOT NULL,
    location         TEXT,
    observed_at      TEXT NOT NULL,
    intent_score     INTEGER NOT NULL CHECK (intent_score BETWEEN 0 AND 100),
    intent_level     TEXT NOT NULL CHECK (intent_level IN ('HIGH', 'MEDIUM', 'LOW')),
    reasons          TEXT NOT NULL,
    service_needed   TEXT,
    company_key      TEXT,
    suggested_response TEXT,
    status           TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'RESPONSE_APPROVED', 'DISMISSED')),
    decided_by       TEXT,
    decided_at       TEXT,
    created_by       TEXT NOT NULL,
    created_at       TEXT NOT NULL
  ) STRICT;
  CREATE INDEX intent_signals_level_idx ON intent_signals (intent_level, status);
  `,
  // v7: decyzja zamraża treść (temat, tekst, link CTA) – dokładnie to, co człowiek zatwierdził; wersja klasyfikatora intencji.
  `
  ALTER TABLE message_drafts ADD COLUMN cta_url TEXT;
  ALTER TABLE intent_signals ADD COLUMN scorer_version INTEGER NOT NULL DEFAULT 1;
  `,
  // v8: znacznik „prace wykonane” (decyzja człowieka). AFTER = pierwszy pomiar po tym znaczniku; bez niego kolejny audyt to zwykły re-audyt.
  `
  CREATE TABLE work_completions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    firm_id      TEXT NOT NULL REFERENCES firms (firm_id),
    completed_at TEXT NOT NULL,
    summary      TEXT NOT NULL,
    decided_by   TEXT NOT NULL,
    created_at   TEXT NOT NULL
  ) STRICT;
  CREATE INDEX work_completions_firm_idx ON work_completions (firm_id, completed_at);
  `,
  // v9: Contract Engine – zdarzenia umowy i projektu (tylko dopisywanie; stan = odtworzenie przejść). Każde zdarzenie to decyzja człowieka.
  // Nic nie jest wysyłane ani podpisywane przez system; audyty, firmy i wcześniejsze decyzje bez zmian.
  `
  CREATE TABLE contract_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key  TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('state', 'scope', 'timeline', 'work_started')),
    to_state     TEXT,
    payload      TEXT,
    decided_by   TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at   TEXT NOT NULL
  ) STRICT;
  CREATE INDEX contract_events_key_idx ON contract_events (company_key, id);
  CREATE TRIGGER contract_events_no_update BEFORE UPDATE ON contract_events BEGIN SELECT RAISE(ABORT, 'contract_events is append-only'); END;
  CREATE TRIGGER contract_events_no_delete BEFORE DELETE ON contract_events BEGIN SELECT RAISE(ABORT, 'contract_events is append-only'); END;
  `,
  // v10: „co zmieniliśmy” jako lista elementów powiązanych z faktami audytu (raport przed/po rozdziela nasze zmiany od niezwiązanych).
  // Tylko nowa kolumna (NULL dla starszych wpisów); audyty i wcześniejsze zgłoszenia prac bez zmian.
  `
  ALTER TABLE work_completions ADD COLUMN changes TEXT;
  `,
  // v11: umowa → onboarding → projekt. Wszystko tylko dopisywane (triggery), klucz = firm_id Tidyrow (stały, w przeciwieństwie do klucza rekordu).
  //  - sow_versions: zamrożone wersje SOW (v1 = Scope Baseline; kolejne tylko przez zatwierdzony Change Order),
  //  - change_events: wniosek o zmianę → decyzja człowieka,
  //  - access_events: statusy dostępu i backupu (BEZ haseł: tylko status i notatka bez danych logowania),
  //  - template_reviews: przegląd prawny konkretnej wersji (hash) szablonu umowy – wpis tylko przez człowieka.
  `
  CREATE TABLE sow_versions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    firm_id     TEXT NOT NULL,
    version     INTEGER NOT NULL CHECK (version >= 1),
    origin      TEXT NOT NULL CHECK (origin IN ('baseline', 'change_order')),
    change_id   INTEGER,
    sow         TEXT NOT NULL,
    sow_hash    TEXT NOT NULL,
    approved_by TEXT NOT NULL CHECK (length(trim(approved_by)) > 0),
    created_at  TEXT NOT NULL,
    UNIQUE (firm_id, version)
  ) STRICT;
  CREATE TRIGGER sow_versions_no_update BEFORE UPDATE ON sow_versions BEGIN SELECT RAISE(ABORT, 'sow_versions is append-only'); END;
  CREATE TRIGGER sow_versions_no_delete BEFORE DELETE ON sow_versions BEGIN SELECT RAISE(ABORT, 'sow_versions is append-only'); END;
  CREATE TABLE change_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    firm_id     TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('request', 'approve', 'reject')),
    request_id  INTEGER,
    payload     TEXT,
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE INDEX change_events_firm_idx ON change_events (firm_id, id);
  CREATE TRIGGER change_events_no_update BEFORE UPDATE ON change_events BEGIN SELECT RAISE(ABORT, 'change_events is append-only'); END;
  CREATE TRIGGER change_events_no_delete BEFORE DELETE ON change_events BEGIN SELECT RAISE(ABORT, 'change_events is append-only'); END;
  CREATE TABLE access_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    firm_id     TEXT NOT NULL,
    item        TEXT NOT NULL CHECK (item IN ('website', 'hosting', 'repository', 'dns', 'analytics', 'backup', 'scope')),
    status      TEXT NOT NULL CHECK (status IN ('required', 'not_required', 'requested', 'granted', 'confirmed', 'revoked')),
    note        TEXT,
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE INDEX access_events_firm_idx ON access_events (firm_id, id);
  CREATE TRIGGER access_events_no_update BEFORE UPDATE ON access_events BEGIN SELECT RAISE(ABORT, 'access_events is append-only'); END;
  CREATE TRIGGER access_events_no_delete BEFORE DELETE ON access_events BEGIN SELECT RAISE(ABORT, 'access_events is append-only'); END;
  CREATE TABLE template_reviews (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id   TEXT NOT NULL,
    template_hash TEXT NOT NULL,
    reviewer      TEXT NOT NULL CHECK (length(trim(reviewer)) > 0),
    recorded_by   TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
    reviewed_at   TEXT NOT NULL,
    created_at    TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER template_reviews_no_update BEFORE UPDATE ON template_reviews BEGIN SELECT RAISE(ABORT, 'template_reviews is append-only'); END;
  CREATE TRIGGER template_reviews_no_delete BEFORE DELETE ON template_reviews BEGIN SELECT RAISE(ABORT, 'template_reviews is append-only'); END;
  `,
  // v12: ręczne dane firmy w Company 360 (audit trail pól, tylko dopisywanie). Przechowywane są wyłącznie zmienione pola,
  // nie kopia bazy firm. Ręczna wartość ma pierwszeństwo przed danymi automatycznymi; automat nigdy tu nie pisze.
  `
  CREATE TABLE company_edits (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    record_key  TEXT NOT NULL,
    anchors     TEXT NOT NULL CHECK (json_valid(anchors) AND json_array_length(anchors) > 0),
    field       TEXT NOT NULL CHECK (field IN ('trading_name', 'website', 'email', 'phone', 'facebook', 'instagram', 'address', 'town', 'postcode', 'website_verified')),
    old_value   TEXT,
    new_value   TEXT,
    note        TEXT,
    source      TEXT NOT NULL CHECK (source = 'manual'),
    edited_by   TEXT NOT NULL CHECK (length(trim(edited_by)) > 1),
    edited_at   TEXT NOT NULL
  ) STRICT;
  CREATE INDEX company_edits_record ON company_edits (record_key, field, id);
  CREATE TRIGGER company_edits_no_update BEFORE UPDATE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  CREATE TRIGGER company_edits_no_delete BEFORE DELETE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  `,
  // v13: weryfikacja ręcznych kontaktów (e-mail, telefon, Facebook, Instagram) z opisem dowodu – rozszerzenie listy pól.
  // SQLite nie zmienia CHECK w miejscu: przebudowa tabeli z przeniesieniem wszystkich wierszy (bez utraty historii).
  `
  CREATE TABLE company_edits_v13 (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    record_key  TEXT NOT NULL,
    anchors     TEXT NOT NULL CHECK (json_valid(anchors) AND json_array_length(anchors) > 0),
    field       TEXT NOT NULL CHECK (field IN ('trading_name', 'website', 'email', 'phone', 'facebook', 'instagram', 'address', 'town', 'postcode',
                                               'website_verified', 'email_verified', 'phone_verified', 'facebook_verified', 'instagram_verified')),
    old_value   TEXT,
    new_value   TEXT,
    note        TEXT,
    source      TEXT NOT NULL CHECK (source = 'manual'),
    edited_by   TEXT NOT NULL CHECK (length(trim(edited_by)) > 1),
    edited_at   TEXT NOT NULL
  ) STRICT;
  INSERT INTO company_edits_v13 (id, record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at)
    SELECT id, record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at FROM company_edits;
  DROP TABLE company_edits;
  ALTER TABLE company_edits_v13 RENAME TO company_edits;
  CREATE INDEX company_edits_record ON company_edits (record_key, field, id);
  CREATE TRIGGER company_edits_no_update BEFORE UPDATE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  CREATE TRIGGER company_edits_no_delete BEFORE DELETE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  `,
  // v14: pełna karta firmy (nazwa prawna, numer CH, kraj, formularz kontaktowy, preferowany kanał) – przebudowa CHECK z przeniesieniem wierszy.
  `
  CREATE TABLE company_edits_v14 (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    record_key  TEXT NOT NULL,
    anchors     TEXT NOT NULL CHECK (json_valid(anchors) AND json_array_length(anchors) > 0),
    field       TEXT NOT NULL CHECK (field IN ('legal_name', 'trading_name', 'ch_number', 'address', 'town', 'postcode', 'country', 'email', 'phone', 'website',
                                               'facebook', 'instagram', 'contact_form', 'preferred_contact', 'website_verified', 'email_verified', 'phone_verified',
                                               'facebook_verified', 'instagram_verified', 'contact_form_verified')),
    old_value   TEXT,
    new_value   TEXT,
    note        TEXT,
    source      TEXT NOT NULL CHECK (source = 'manual'),
    edited_by   TEXT NOT NULL CHECK (length(trim(edited_by)) > 1),
    edited_at   TEXT NOT NULL
  ) STRICT;
  INSERT INTO company_edits_v14 (id, record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at)
    SELECT id, record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at FROM company_edits;
  DROP TABLE company_edits;
  ALTER TABLE company_edits_v14 RENAME TO company_edits;
  CREATE INDEX company_edits_record ON company_edits (record_key, field, id);
  CREATE TRIGGER company_edits_no_update BEFORE UPDATE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  CREATE TRIGGER company_edits_no_delete BEFORE DELETE ON company_edits BEGIN SELECT RAISE(ABORT, 'company_edits is append-only'); END;
  `,
  // v15: przegląd prawny wzoru umowy i Improvement Commitment (tylko dopisywane, snapshot treści przy każdym zdarzeniu).
  `
  CREATE TABLE legal_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    document     TEXT NOT NULL CHECK (document IN ('contract', 'commitment')),
    version_hash TEXT NOT NULL,
    action       TEXT NOT NULL CHECK (action IN ('ready', 'sent', 'result', 'approve')),
    solicitor    TEXT,
    review_date  TEXT,
    result       TEXT CHECK (result IN ('APPROVED', 'CHANGES_REQUIRED')),
    notes        TEXT,
    content      TEXT NOT NULL,
    decided_by   TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at   TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER legal_events_no_update BEFORE UPDATE ON legal_events BEGIN SELECT RAISE(ABORT, 'legal_events is append-only'); END;
  CREATE TRIGGER legal_events_no_delete BEFORE DELETE ON legal_events BEGIN SELECT RAISE(ABORT, 'legal_events is append-only'); END;
  `,
  // v16: każda decyzja o wiadomości Tidyrow z dokładną treścią, marką i kanałem (tylko dopisywane).
  `
  CREATE TABLE message_approvals (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key  TEXT NOT NULL,
    kind         TEXT NOT NULL,
    brand        TEXT NOT NULL CHECK (brand IN ('TIDYROW', 'LINKARO')),
    channel      TEXT NOT NULL CHECK (channel = 'EMAIL'),
    decision     TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
    content_hash TEXT NOT NULL,
    subject      TEXT NOT NULL,
    body_text    TEXT NOT NULL,
    decided_by   TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    decided_at   TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER message_approvals_no_update BEFORE UPDATE ON message_approvals BEGIN SELECT RAISE(ABORT, 'message_approvals is append-only'); END;
  CREATE TRIGGER message_approvals_no_delete BEFORE DELETE ON message_approvals BEGIN SELECT RAISE(ABORT, 'message_approvals is append-only'); END;
  `,
  // v17: Intent Alerts. Decyzje o odpowiedzi w dzienniku tylko dopisywanym; zgoda dotyczy odcisku konkretnej treści.
  `
  ALTER TABLE intent_signals ADD COLUMN dedupe_key TEXT;
  ALTER TABLE intent_signals ADD COLUMN notify_status TEXT;
  CREATE UNIQUE INDEX intent_signals_dedupe_idx ON intent_signals (dedupe_key) WHERE dedupe_key IS NOT NULL;
  CREATE TABLE intent_decisions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    signal_id    INTEGER NOT NULL REFERENCES intent_signals (id),
    action       TEXT NOT NULL CHECK (action IN ('APPROVED', 'REJECTED', 'DEFERRED', 'EDITED', 'POSTED_MANUALLY', 'RESPONSE_RECEIVED', 'SENT_API')),
    content_hash TEXT,
    response     TEXT,
    external_id  TEXT,
    decided_by   TEXT NOT NULL,
    decided_at   TEXT NOT NULL
  ) STRICT;
  CREATE INDEX intent_decisions_signal_idx ON intent_decisions (signal_id, id);
  CREATE TRIGGER intent_decisions_no_update BEFORE UPDATE ON intent_decisions BEGIN SELECT RAISE(ABORT, 'append-only'); END;
  CREATE TRIGGER intent_decisions_no_delete BEFORE DELETE ON intent_decisions BEGIN SELECT RAISE(ABORT, 'append-only'); END;
  `,
  // v18: subskrypcje powiadomień przeglądarki (urządzenia Oskara).
  `
  CREATE TABLE push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  // v19: sparowany telefon (tylko moduł Intencji) i powiązanie z nim powiadomień.
  `
  CREATE TABLE paired_devices (
    id           INTEGER PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    csrf         TEXT NOT NULL,
    peer         TEXT NOT NULL,
    label        TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at   TEXT
  ) STRICT;
  ALTER TABLE push_subscriptions ADD COLUMN device_id INTEGER;
  `,
  // v20: jedna bramka przed komunikacją: odbiorca w zapisie zgody oraz „nie kontaktuj” / „odłóż”.
  `
  ALTER TABLE message_approvals ADD COLUMN recipient TEXT;
  CREATE TABLE contact_holds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key TEXT NOT NULL,
    hold        TEXT NOT NULL CHECK (hold IN ('DO_NOT_CONTACT', 'DEFERRED', 'RELEASED')),
    until       TEXT,
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER contact_holds_no_update BEFORE UPDATE ON contact_holds BEGIN SELECT RAISE(ABORT, 'contact_holds is append-only'); END;
  CREATE TRIGGER contact_holds_no_delete BEFORE DELETE ON contact_holds BEGIN SELECT RAISE(ABORT, 'contact_holds is append-only'); END;
  `,
  // v21: lejek „wartość najpierw”: email z audytem jako osobna wiadomość (historia pierwszego kontaktu zostaje) i fakty klienta.
  `
  CREATE TABLE message_drafts_v21 (
    company_key  TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('claim_profile', 'website_review', 'website_build', 'proposal', 'before_after', 'audit_report')),
    status       TEXT NOT NULL CHECK (status IN ('DRAFT', 'READY_FOR_HUMAN_REVIEW', 'APPROVED', 'REJECTED')),
    subject      TEXT,
    body_text    TEXT,
    cta_url      TEXT,
    edited       INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
    source_hash  TEXT NOT NULL,
    decided_by   TEXT,
    decided_at   TEXT,
    updated_at   TEXT NOT NULL,
    PRIMARY KEY (company_key, kind),
    CHECK (status NOT IN ('APPROVED', 'REJECTED') OR (decided_by IS NOT NULL AND length(trim(decided_by)) > 0))
  ) STRICT;
  INSERT INTO message_drafts_v21 (company_key, kind, status, subject, body_text, cta_url, edited, source_hash, decided_by, decided_at, updated_at)
    SELECT company_key, kind, status, subject, body_text, cta_url, edited, source_hash, decided_by, decided_at, updated_at FROM message_drafts;
  DROP TABLE message_drafts;
  ALTER TABLE message_drafts_v21 RENAME TO message_drafts;
  CREATE TABLE funnel_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key TEXT NOT NULL,
    event       TEXT NOT NULL CHECK (event IN ('FIRST_CONTACT_SENT', 'AUDIT_REQUESTED', 'AUDIT_SENT', 'PROPOSAL_REQUESTED')),
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER funnel_events_no_update BEFORE UPDATE ON funnel_events BEGIN SELECT RAISE(ABORT, 'funnel_events is append-only'); END;
  CREATE TRIGGER funnel_events_no_delete BEFORE DELETE ON funnel_events BEGIN SELECT RAISE(ABORT, 'funnel_events is append-only'); END;
  `,
  // v22: Client Inbox. Przychodzące wiadomości i decyzje o nich tylko dopisywane; Message-ID chroni przed podwójnym przetworzeniem.
  `
  CREATE TABLE inbound_messages (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id     TEXT NOT NULL UNIQUE,
    in_reply_to    TEXT,
    brand          TEXT NOT NULL CHECK (brand IN ('TIDYROW', 'LINKARO')),
    from_address   TEXT NOT NULL,
    from_name      TEXT,
    subject        TEXT NOT NULL,
    body_text      TEXT NOT NULL,
    attachments    TEXT NOT NULL DEFAULT '[]',
    received_at    TEXT NOT NULL,
    company_key    TEXT,
    match_method   TEXT CHECK (match_method IN ('THREAD', 'EMAIL')),
    classification TEXT NOT NULL,
    confidence     REAL NOT NULL,
    return_date    TEXT,
    action         TEXT NOT NULL,
    needs_damian   INTEGER NOT NULL CHECK (needs_damian IN (0, 1)),
    reply_subject  TEXT,
    reply_text     TEXT,
    reply_review   TEXT,
    reply_ready    INTEGER NOT NULL DEFAULT 0 CHECK (reply_ready IN (0, 1)),
    created_at     TEXT NOT NULL
  ) STRICT;
  CREATE TABLE inbound_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    inbound_id INTEGER NOT NULL REFERENCES inbound_messages(id),
    kind       TEXT NOT NULL CHECK (kind IN ('MATCH', 'CLASSIFY', 'ACTION', 'NEEDS', 'HANDLED')),
    value      TEXT NOT NULL,
    decided_by TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER inbound_messages_no_update BEFORE UPDATE ON inbound_messages BEGIN SELECT RAISE(ABORT, 'inbound_messages is append-only'); END;
  CREATE TRIGGER inbound_messages_no_delete BEFORE DELETE ON inbound_messages BEGIN SELECT RAISE(ABORT, 'inbound_messages is append-only'); END;
  CREATE TRIGGER inbound_events_no_update BEFORE UPDATE ON inbound_events BEGIN SELECT RAISE(ABORT, 'inbound_events is append-only'); END;
  CREATE TRIGGER inbound_events_no_delete BEFORE DELETE ON inbound_events BEGIN SELECT RAISE(ABORT, 'inbound_events is append-only'); END;
  `,
  // v23: dostępność Tidyrow (kto i kiedy zmienił); tylko dopisywanie.
  `
  CREATE TABLE capacity_events (
    id INTEGER PRIMARY KEY,
    previous TEXT NOT NULL,
    new_mode TEXT NOT NULL CHECK (new_mode IN ('OPEN', 'LIMITED', 'CLOSED')),
    changed_by TEXT NOT NULL,
    changed_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER capacity_events_no_update BEFORE UPDATE ON capacity_events BEGIN SELECT RAISE(ABORT, 'capacity_events is append-only'); END;
  CREATE TRIGGER capacity_events_no_delete BEFORE DELETE ON capacity_events BEGIN SELECT RAISE(ABORT, 'capacity_events is append-only'); END;
  CREATE TABLE decision_notes (
    id INTEGER PRIMARY KEY,
    company_key TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    reason TEXT,
    decided_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER decision_notes_no_update BEFORE UPDATE ON decision_notes BEGIN SELECT RAISE(ABORT, 'decision_notes is append-only'); END;
  CREATE TRIGGER decision_notes_no_delete BEFORE DELETE ON decision_notes BEGIN SELECT RAISE(ABORT, 'decision_notes is append-only'); END;
  `,
  // v24: polityka outreach (zdarzenia), potwierdzony typ odbiorcy i ślad zgodności wysyłek. Tylko dopisywanie.
  `
  CREATE TABLE outreach_policy_events (
    id INTEGER PRIMARY KEY,
    version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('DRAFT', 'READY_FOR_REVIEW', 'APPROVED', 'SUPERSEDED')),
    document_hash TEXT NOT NULL,
    detail TEXT NOT NULL,
    recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER outreach_policy_events_no_update BEFORE UPDATE ON outreach_policy_events BEGIN SELECT RAISE(ABORT, 'outreach_policy_events is append-only'); END;
  CREATE TRIGGER outreach_policy_events_no_delete BEFORE DELETE ON outreach_policy_events BEGIN SELECT RAISE(ABORT, 'outreach_policy_events is append-only'); END;
  CREATE TABLE subscriber_classifications (
    id INTEGER PRIMARY KEY,
    company_key TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('CORPORATE', 'INDIVIDUAL_OR_OTHER')),
    evidence TEXT NOT NULL,
    decided_by TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER subscriber_classifications_no_update BEFORE UPDATE ON subscriber_classifications BEGIN SELECT RAISE(ABORT, 'subscriber_classifications is append-only'); END;
  CREATE TRIGGER subscriber_classifications_no_delete BEFORE DELETE ON subscriber_classifications BEGIN SELECT RAISE(ABORT, 'subscriber_classifications is append-only'); END;
  CREATE TABLE outreach_compliance_log (
    id INTEGER PRIMARY KEY,
    company_key TEXT NOT NULL,
    subscriber_type TEXT NOT NULL,
    channel TEXT NOT NULL,
    provenance TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    eligibility_result TEXT NOT NULL,
    suppression_checked_at TEXT NOT NULL,
    sent_at TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER outreach_compliance_log_no_update BEFORE UPDATE ON outreach_compliance_log BEGIN SELECT RAISE(ABORT, 'outreach_compliance_log is append-only'); END;
  CREATE TRIGGER outreach_compliance_log_no_delete BEFORE DELETE ON outreach_compliance_log BEGIN SELECT RAISE(ABORT, 'outreach_compliance_log is append-only'); END;
  `,
  // v25: sesje administratora przetrwają restart serwera. Tylko skrót SHA-256 identyfikatora z cookie – sam z siebie nie daje dostępu.
  `
  CREATE TABLE admin_sessions (
    digest TEXT PRIMARY KEY,
    expires INTEGER NOT NULL,
    seen INTEGER NOT NULL
  ) STRICT;
  `,
  // v26: opcjonalne 24 h na weryfikację pierwszego kontaktu. Tylko dopisywanie; bez adresów i treści (same skróty).
  `
  CREATE TABLE first_contact_events (
    id INTEGER PRIMARY KEY,
    company_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    event TEXT NOT NULL CHECK (event IN ('SYSTEM_APPROVED', 'REVIEW_REQUESTED', 'RELEASED', 'FINAL_APPROVED', 'NEEDS_DAMIAN')),
    content_hash TEXT NOT NULL,
    contact_hash TEXT NOT NULL,
    code TEXT NOT NULL,
    detail TEXT NOT NULL,
    actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX first_contact_events_company ON first_contact_events (company_key, kind);
  CREATE TRIGGER first_contact_events_no_update BEFORE UPDATE ON first_contact_events BEGIN SELECT RAISE(ABORT, 'first_contact_events is append-only'); END;
  CREATE TRIGGER first_contact_events_no_delete BEFORE DELETE ON first_contact_events BEGIN SELECT RAISE(ABORT, 'first_contact_events is append-only'); END;
  `,
  // v27: automatyczna klasyfikacja odbiorców, kursor skrzynki i rejestr wysyłek pierwszego kontaktu (jedna na firmę).
  `
  CREATE TABLE subscriber_lookups (company_key TEXT NOT NULL, outcome TEXT NOT NULL, checked_at TEXT NOT NULL) STRICT;
  CREATE INDEX subscriber_lookups_company ON subscriber_lookups (company_key, checked_at);
  CREATE TABLE manual_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel = 'facebook_manual'),
    message_hash TEXT NOT NULL,
    body_text TEXT NOT NULL,
    sent_by TEXT NOT NULL,
    sent_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE mailbox_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE first_contact_sends (
    company_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('SENDING', 'SENT', 'FAILED')),
    message_id TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  // v28: dziennik wszystkiego, co system sam wysłał (dedupe, wątek, zwroty, historia rozmowy).
  `
  CREATE TABLE outbound_messages (
    ref TEXT PRIMARY KEY,
    company_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    body_text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('SENDING', 'SENT', 'FAILED')),
    message_id TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  // v29: „Odrzuć” i „Usuń rekord”. Nic nie jest kasowane: to znaczniki, więc tożsamość i historia zostają, a import nie tworzy firmy od nowa.
  `
  CREATE TABLE record_removals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key TEXT NOT NULL,
    action      TEXT NOT NULL CHECK (action IN ('REJECTED', 'DELETED', 'RESTORED')),
    reason      TEXT,
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER record_removals_no_update BEFORE UPDATE ON record_removals BEGIN SELECT RAISE(ABORT, 'record_removals is append-only'); END;
  CREATE TRIGGER record_removals_no_delete BEFORE DELETE ON record_removals BEGIN SELECT RAISE(ABORT, 'record_removals is append-only'); END;
  `,
  // v30: wyniki automatycznej weryfikacji kontaktu. Zwykła tabela (nie tylko dopisywanie): retencja musi móc ją czyścić.
  `
  CREATE TABLE contact_verifications (
    company_key TEXT NOT NULL,
    field TEXT NOT NULL CHECK (field IN ('website', 'email', 'phone', 'facebook', 'instagram')),
    value TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('VERIFIED', 'PROBABLE', 'UNCONFIRMED', 'AMBIGUOUS', 'INVALID', 'RETRY')),
    source_type TEXT,
    source_url TEXT,
    reason TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    PRIMARY KEY (company_key, field)
  ) STRICT;
  `,
  // v31: FACEBOOK INTENT – ręczna watchlista źródeł (nic nie jest z nich pobierane) i pola ręcznie dodanego posta.
  `
  CREATE TABLE intent_watch_sources (
    id           INTEGER PRIMARY KEY,
    source_url   TEXT NOT NULL,
    url_key      TEXT NOT NULL UNIQUE,
    source_type  TEXT NOT NULL CHECK (source_type IN ('GROUP', 'PAGE', 'PROFILE', 'UNKNOWN')),
    label        TEXT,
    added_by     TEXT NOT NULL,
    added_at     TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('MANUAL_WATCH', 'OFFICIAL_API_AVAILABLE', 'UNAVAILABLE', 'NEEDS_REVIEW')),
    enabled      INTEGER NOT NULL DEFAULT 1,
    manual_note  TEXT,
    last_checked TEXT,
    removed_at   TEXT
  );
  ALTER TABLE intent_signals ADD COLUMN source_url TEXT;
  ALTER TABLE intent_signals ADD COLUMN area TEXT;
  ALTER TABLE intent_signals ADD COLUMN business_name TEXT;
  ALTER TABLE intent_signals ADD COLUMN business_url TEXT;
  ALTER TABLE intent_signals ADD COLUMN author_public TEXT;
  `,
  // vNEXT: cykl życia rozmowy e-mail. Tylko dopisywanie: zamknięcia po intencji klienta i fakty wysłanego follow-up.
  // Brak wysyłki w tym kroku: FOLLOW_UP_SENT zapisuje dopiero osobna, zatwierdzona ścieżka (dziś outreach STOP).
  `
  CREATE TABLE lifecycle_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company_key TEXT NOT NULL,
    event       TEXT NOT NULL CHECK (event IN ('CLOSED_NOT_INTERESTED', 'CLOSED_HAS_WEBSITE', 'CLOSED_WRONG_RECIPIENT', 'FOLLOW_UP_SENT')),
    source      TEXT NOT NULL CHECK (length(trim(source)) > 0),
    decided_by  TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
    created_at  TEXT NOT NULL
  ) STRICT;
  CREATE INDEX lifecycle_events_company ON lifecycle_events (company_key);
  CREATE TRIGGER lifecycle_events_no_update BEFORE UPDATE ON lifecycle_events BEGIN SELECT RAISE(ABORT, 'lifecycle_events is append-only'); END;
  CREATE TRIGGER lifecycle_events_no_delete BEFORE DELETE ON lifecycle_events BEGIN SELECT RAISE(ABORT, 'lifecycle_events is append-only'); END;
  `,
];

/** Otwiera bazę (WAL, klucze obce, oczekiwanie na blokadę) i stosuje brakujące migracje. `:memory:` działa w testach. */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = row.user_version; version < MIGRATIONS.length; version += 1) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version] as string);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return db;
}

/**
 * Transakcja z natychmiastową blokadą zapisu; wynik funkcji jest zwracany po COMMIT.
 * Wywołanie zagnieżdżone dołącza do transakcji zewnętrznej (zatwierdza ją wywołanie zewnętrzne),
 * dzięki czemu operacje zapisu można składać w większe partie bez osobnych transakcji na każdy wiersz.
 */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
