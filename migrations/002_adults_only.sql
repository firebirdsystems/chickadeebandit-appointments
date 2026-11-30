-- "Adults only": shared with every adult, hidden from children and guests.
--
-- `visibility` keeps its two values. Its CHECK allows only those two, and a
-- CHECK cannot be changed without rebuilding the table, which the hub refuses
-- (no DROP, no RENAME). So "Adults only" is stored as visibility = 'private'
-- with adults_share = 1, and `audience` combines them for the row policy.
--
-- Anything that checks only `visibility`, such as the calendar gate, reads the
-- row as private. A plain `audience` column would be less safe: a page still
-- open on the old version saves `visibility` alone, so a household row it made
-- private would keep audience = 'household' even after a reload. That page
-- can't clear `adults_share` either, so a row that was already "Adults only"
-- can become "Adults only" again when it's saved there as "Only me". Such a
-- page is short-lived, so this is accepted (see README.md).
--
-- VIRTUAL, because SQLite cannot add a STORED generated column to a table. No
-- existing row is rewritten, and each one's audience is its visibility.
ALTER TABLE app_appointments__appointments
  ADD COLUMN adults_share INTEGER NOT NULL DEFAULT 0 CHECK (adults_share IN (0, 1));

ALTER TABLE app_appointments__appointments
  ADD COLUMN audience TEXT GENERATED ALWAYS AS (
    CASE WHEN visibility = 'private' AND adults_share = 1 THEN 'adults' ELSE visibility END
  ) VIRTUAL;

-- Whether the "time to book" email may go out: reminders are on and no slot is
-- booked. `date_reminders` reads this as its on/off switch. It is worked out
-- from `remind` rather than saved over it, so clearing a booking brings back
-- whatever the household had chosen.
ALTER TABLE app_appointments__appointments
  ADD COLUMN remind_to_book INTEGER GENERATED ALWAYS AS (
    CASE WHEN remind = 1 AND scheduled_date = '' THEN 1 ELSE 0 END
  ) VIRTUAL;
