ALTER TABLE admins ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
-- The DevOps bootstrap account was created with a known, documented password — force a change
-- on first login so that password stops being valid credentials as soon as it's used once.
UPDATE admins SET must_change_password = true WHERE email = 'devops@sutra.breezestay.in';
