-- ---------------------------------------------------------------------------
-- 53: Bank advice runs
--
-- An advice file is generated once per bank group from a FINALIZED batch,
-- reconciled to the batch net total, and stamped with a SHA-256 checksum.
-- The partial unique index is the duplicate-export guard: a group cannot be
-- exported twice while the first export is still live.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.bank_advice_runs (
    id              bigserial PRIMARY KEY,
    payroll_batch_id bigint NOT NULL REFERENCES public.payroll_batches(id),
    bank_group      varchar(32) NOT NULL,
    file_name       text NOT NULL,
    content         text NOT NULL,
    row_count       integer NOT NULL,
    total_amount    numeric(14, 2) NOT NULL,
    checksum        varchar(64) NOT NULL,
    status          varchar(16) NOT NULL DEFAULT 'GENERATED',
    generated_by    bigint REFERENCES public.users(id),
    generated_at    timestamptz NOT NULL DEFAULT now(),
    superseded_at   timestamptz,
    superseded_by   bigint REFERENCES public.users(id),
    CONSTRAINT bank_advice_runs_group_check
        CHECK (bank_group IN ('SBI_INTRA', 'INTERBANK')),
    CONSTRAINT bank_advice_runs_status_check
        CHECK (status IN ('GENERATED', 'SUPERSEDED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS bank_advice_runs_active_unique
    ON public.bank_advice_runs (payroll_batch_id, bank_group)
    WHERE superseded_at IS NULL;

CREATE INDEX IF NOT EXISTS bank_advice_runs_batch_idx
    ON public.bank_advice_runs (payroll_batch_id);

COMMENT ON COLUMN public.bank_advice_runs.checksum IS
    'SHA-256 of the generated file content, hex encoded.';

COMMENT ON COLUMN public.bank_advice_runs.superseded_at IS
    'Set when the file is regenerated; the run is kept for audit, not deleted.';

-- Row level security. bank_advice_runs had RLS disabled while payroll_batches
-- had it, so a division could enumerate and download another division's advice
-- files and see account numbers, IFSC codes and net amounts. The advice file
-- belongs to a batch and inherits that batch's division scope; the service
-- checks it too, but the DB is the boundary.
ALTER TABLE public.bank_advice_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY payroll_advice_scope_policy ON public.bank_advice_runs
    FOR ALL
    TO ssga_app
    USING (
        EXISTS (
            SELECT 1 FROM public.payroll_batches b
            WHERE b.id = bank_advice_runs.payroll_batch_id
              AND app.can_access_division(b.division_id)
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.payroll_batches b
            WHERE b.id = bank_advice_runs.payroll_batch_id
              AND app.can_access_division(b.division_id)
        )
    );

GRANT SELECT, INSERT, UPDATE ON TABLE public.bank_advice_runs TO ssga_app;
GRANT SELECT, USAGE ON SEQUENCE public.bank_advice_runs_id_seq TO ssga_app;