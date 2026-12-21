type Snapshot = {
  schemaVersion?: number;
  tax?: number;
  gst?: { customerPlatformFee?: { totalPaise?: number } };
};

export function platformFeeGstPaise(snapshot: Snapshot) {
  // Version 2 stored zero tax without a separate GST breakdown.
  // Version 3 tax can include partner commission GST as well.
  return snapshot.gst?.customerPlatformFee?.totalPaise ??
    (snapshot.schemaVersion === 2 && snapshot.tax === 0 ? 0 : undefined);
}
