export const EXTERNAL_FINANCIAL_OPERATIONS_ENABLED =
  "EXTERNAL_FINANCIAL_OPERATIONS_ENABLED";

export function validateExternalFinancialOperationsConfig(
  config: Record<string, unknown>,
) {
  if (
    config[EXTERNAL_FINANCIAL_OPERATIONS_ENABLED] !== "true" &&
    config[EXTERNAL_FINANCIAL_OPERATIONS_ENABLED] !== "false"
  ) {
    throw new Error(
      `${EXTERNAL_FINANCIAL_OPERATIONS_ENABLED} must be exactly true or false`,
    );
  }
  return config;
}

export function assertExternalFinancialOperationEnabled(
  value: unknown,
  operation: string,
) {
  if (value !== "true") {
    throw new Error(
      `${EXTERNAL_FINANCIAL_OPERATIONS_ENABLED}=${String(value ?? "unset")}: ${operation} is disabled`,
    );
  }
}
