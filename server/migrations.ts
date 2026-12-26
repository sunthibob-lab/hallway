// Applied in order, once each, when the server starts. Never edit an entry that has shipped: add a new one.
export const migrations: string[] = [
  `
  create table users (
    id bigint generated always as identity primary key,
    username text not null check (username ~ '^[a-z0-9_.]{3,20}$'),
    display_name text not null,
    password_hash text not null,
    recovery_hash text not null,
    bio text not null default '',
    avatar_id uuid,
    hue int not null default 0,
    status_pref text not null default 'online' check (status_pref in ('online','dnd','invisible')),
    settings jsonb not null default '{}',
    is_admin boolean not null default false,
    suspended_at timestamptz,
    last_active_at timestamptz not null default now(),
    created_at timestamptz not null default now()
  );
  create unique index users_username on users (username);

  create table sessions (
    token_hash text primary key,
    user_id bigint not null references users on delete cascade,
    label text not null default '',
    created_at timestamptz not null default now(),
    last_used_at timestamptz not null default now(),
    expires_at timestamptz not null
  );
  create index sessions_user on sessions (user_id);

  create table friend_requests (
    from_id bigint not null references users on delete cascade,
    to_id bigint not null references users on delete cascade,
    created_at timestamptz not null default now(),
    primary key (from_id, to_id)
  );
  create index friend_requests_to on friend_requests (to_id);

  -- Stored once per pair, with the smaller id first.
  create table friendships (
    a_id bigint not null references users on delete cascade,
    b_id bigint not null references users on delete cascade,
    created_at timestamptz not null default now(),
    primary key (a_id, b_id),
    check (a_id < b_id)
  );
  create index friendships_b on friendships (b_id);

  create table blocks (
    blocker_id bigint not null references users on delete cascade,
    blocked_id bigint not null references users on delete cascade,
    created_at timestamptz not null default now(),
    primary key (blocker_id, blocked_id)
  );
  create index blocks_blocked on blocks (blocked_id);

  create table spaces (
    id bigint generated always as identity primary key,
    name text not null,
    description text not null default '',
    icon_id uuid,
    hue int not null default 0,
    is_public boolean not null default false,
    owner_id bigint not null references users,
    perms jsonb not null default '{}',
    created_at timestamptz not null default now()
  );
  create index spaces_public on spaces (is_public) where is_public;

  create table space_members (
    space_id bigint not null references spaces on delete cascade,
    user_id bigint not null references users on delete cascade,
    role text not null default 'member' check (role in ('owner','admin','moderator','member')),
    timeout_until timestamptz,
    joined_at timestamptz not null default now(),
    primary key (space_id, user_id)
  );
  create index space_members_user on space_members (user_id);

  create table space_bans (
    space_id bigint not null references spaces on delete cascade,
    user_id bigint not null references users on delete cascade,
    banned_by bigint references users on delete set null,
    created_at timestamptz not null default now(),
    primary key (space_id, user_id)
  );

  create table invites (
    code text primary key,
    space_id bigint not null references spaces on delete cascade,
    created_by bigint references users on delete set null,
    expires_at timestamptz not null,
    max_uses int,
    uses int not null default 0,
    created_at timestamptz not null default now()
  );
  create index invites_space on invites (space_id);

  create table channels (
    id bigint generated always as identity primary key,
    kind text not null check (kind in ('dm','group_dm','text','voice')),
    space_id bigint references spaces on delete cascade,
    dm_key text unique,
    name text not null default '',
    topic text not null default '',
    read_only boolean not null default false,
    staff_only boolean not null default false,
    owner_id bigint references users on delete set null,
    position int not null default 0,
    last_message_at timestamptz,
    created_at timestamptz not null default now(),
    check ((space_id is null) = (kind in ('dm','group_dm')))
  );
  create index channels_space on channels (space_id);

  create table channel_members (
    channel_id bigint not null references channels on delete cascade,
    user_id bigint not null references users on delete cascade,
    joined_at timestamptz not null default now(),
    primary key (channel_id, user_id)
  );
  create index channel_members_user on channel_members (user_id);

  create table messages (
    id bigint generated always as identity primary key,
    channel_id bigint not null references channels on delete cascade,
    author_id bigint not null references users on delete cascade,
    type text not null default 'text',
    content text not null default '',
    meta jsonb,
    reply_to bigint references messages on delete set null,
    mentions bigint[] not null default '{}',
    created_at timestamptz not null default now(),
    edited_at timestamptz
  );
  create index messages_channel on messages (channel_id, id desc);
  create index messages_author on messages (author_id);
  create index messages_reply on messages (reply_to) where reply_to is not null;

  create table reactions (
    message_id bigint not null references messages on delete cascade,
    user_id bigint not null references users on delete cascade,
    emoji text not null,
    created_at timestamptz not null default now(),
    primary key (message_id, user_id, emoji)
  );

  create table channel_state (
    channel_id bigint not null references channels on delete cascade,
    user_id bigint not null references users on delete cascade,
    last_read_id bigint not null default 0,
    muted boolean not null default false,
    primary key (channel_id, user_id)
  );

  create table files (
    id uuid primary key,
    purpose text not null check (purpose in ('avatar','icon','attachment')),
    uploader_id bigint references users on delete cascade,
    channel_id bigint references channels on delete cascade,
    message_id bigint references messages on delete cascade,
    name text not null,
    mime text not null,
    size int not null,
    width int,
    height int,
    data bytea,
    created_at timestamptz not null default now()
  );
  create index files_message on files (message_id);
  create index files_channel on files (channel_id);
  create index files_uploader on files (uploader_id);

  create table reports (
    id bigint generated always as identity primary key,
    reporter_id bigint references users on delete set null,
    target_id bigint references users on delete set null,
    space_id bigint references spaces on delete set null,
    channel_id bigint references channels on delete set null,
    message_id bigint references messages on delete set null,
    reason text not null,
    details text not null default '',
    snapshot text not null default '',
    status text not null default 'open' check (status in ('open','resolved','dismissed')),
    handled_by bigint references users on delete set null,
    handled_at timestamptz,
    created_at timestamptz not null default now()
  );
  create index reports_open on reports (status, created_at desc);

  create table audit_log (
    id bigint generated always as identity primary key,
    space_id bigint references spaces on delete cascade,
    actor_id bigint references users on delete set null,
    action text not null,
    target text not null default '',
    created_at timestamptz not null default now()
  );
  create index audit_space on audit_log (space_id, id desc);
  `,

  // Some hosts (Supabase) offer every table over a public web API unless row security is on.
  // Hallway's own login owns the tables, so this doesn't affect it. Do the same for any new table.
  `
  do $$ declare t record; begin
    for t in select tablename from pg_tables where schemaname = current_schema() and tableowner = current_user loop
      execute format('alter table %I enable row level security', t.tablename);
    end loop;
  end $$;
  `,
]

/** Speeds up message search. Optional: some hosts do not allow extensions, and search works without it. */
export const optionalSearchIndex = `
  create extension if not exists pg_trgm;
  create index if not exists messages_search on messages using gin (content gin_trgm_ops);
`
