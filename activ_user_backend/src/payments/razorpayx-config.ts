export function validateRazorpayXCredentialMode(config: Record<string, unknown>) {
  const mode = String(config.RAZORPAYX_MODE ?? "");
  const key = String(config.RAZORPAYX_KEY_ID ?? "");
  if (mode !== "TEST" && mode !== "LIVE")
    throw new Error("RAZORPAYX_MODE must be TEST or LIVE");
  const expected = mode === "TEST" ? "rzp_test_" : "rzp_live_";
  if (!key.startsWith(expected))
    throw new Error(`RAZORPAYX_KEY_ID does not match RAZORPAYX_MODE=${mode}`);
}
