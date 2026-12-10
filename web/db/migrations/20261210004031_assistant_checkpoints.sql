-- assistant_checkpoints
-- Runs inside a transaction via web/db/migrate.mjs.

-- One replaceable model checkpoint per conversation. The full UI transcript
-- stays in documents.messages, including any regenerated branches.
create table assistant_checkpoints (
  document_id text not null references documents(id) on delete cascade,
  conversation text not null,
  message_count integer not null,
  prefix_hash text not null,
  summary text not null,
  snapshot text not null,
  primary key (document_id, conversation)
);
