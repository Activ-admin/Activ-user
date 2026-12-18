export function partnerPolicyScopeApproved(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(
    "FINANCIAL_PARTNER_POLICY_SCOPE_APPROVED must be true or false",
  );
}
