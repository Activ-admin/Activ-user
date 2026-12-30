import { createHash } from "node:crypto";

export type UnknownPayoutEvidence = {
  id: string;
  status: string;
  amount: number;
  currency: string;
  mode?: string | null;
  createdAt?: number | null;
  referenceId?: string | null;
  notesBookingId?: string | null;
  utr?: string | null;
};

export function unknownPayoutEvidenceFingerprint(evidence: UnknownPayoutEvidence): string {
  return createHash("sha256").update(JSON.stringify({
    id: evidence.id,
    status: evidence.status,
    amount: evidence.amount,
    currency: evidence.currency,
    mode: evidence.mode ?? null,
    createdAt: evidence.createdAt ?? null,
    referenceId: evidence.referenceId ?? null,
    notesBookingId: evidence.notesBookingId ?? null,
    utr: evidence.utr ?? null,
  })).digest("hex");
}
