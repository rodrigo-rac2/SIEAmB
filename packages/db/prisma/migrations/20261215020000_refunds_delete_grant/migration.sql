-- Refunds (#463, ADR-013): the server role may erase refunds, as it may every other table.
-- The site itself never erases one. The cleanup of the automatic browser tests does:
-- a test payment cannot be removed while a refund points at it.
GRANT DELETE ON "refunds" TO service_role;
