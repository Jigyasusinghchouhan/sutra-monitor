-- smtp_to was the one SMTP field left as plain TEXT while its siblings (host/user/password) are
-- already AES-256-GCM encrypted via *_ciphertext columns. Bring it in line. The existing value is
-- an empty string (never configured), so there's nothing to carry forward.
ALTER TABLE notification_settings ADD COLUMN smtp_to_ciphertext TEXT;
ALTER TABLE notification_settings DROP COLUMN smtp_to;
