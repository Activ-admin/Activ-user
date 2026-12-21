import { expect, it } from 'vitest';
import { platformFeeGstPaise } from '../src/utils/platformFeeGst';

it('shows zero for older bookings with recorded zero tax', () => {
  expect(platformFeeGstPaise({schemaVersion: 2, tax: 0})).toBe(0);
});

it('uses only customer GST and does not guess when missing', () => {
  expect(platformFeeGstPaise({schemaVersion: 3, tax: 900,
    gst: {customerPlatformFee: {totalPaise: 360}}})).toBe(360);
  expect(platformFeeGstPaise({schemaVersion: 3, tax: 900})).toBeUndefined();
  expect(platformFeeGstPaise({})).toBeUndefined();
});
