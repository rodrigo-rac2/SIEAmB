-- The person adds another address to their own account in Meus dados (#437, ADR-011).
-- It is kept unconfirmed until its link is used; this is where such a line says it came from.

ALTER TYPE "UserEmailSource" ADD VALUE 'ADDED_BY_USER';
