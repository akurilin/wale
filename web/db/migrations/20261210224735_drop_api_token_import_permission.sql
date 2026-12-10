-- The deployed token verifier already authorizes create-only imports directly.
alter table api_token drop column allow_import;
